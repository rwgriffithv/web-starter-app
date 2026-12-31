package http

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"strings"
	"testing"
)

// TestAdminUsableStateSolePathAudit enforces the documented sole-path
// assumption: every admin usable -> unusable transition flows through the
// parent admin delete/ban handlers, which hold the PostgreSQL admin lease.
// The parent HTTP surface must never expose the auth service's direct admin
// mutation routes or call those mutations from another handler.
func TestAdminUsableStateSolePathAudit(t *testing.T) {
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatal(err)
	}
	allowedCallers := map[string]map[string]bool{
		"DeleteUser":    {"handleAdminDeleteUser": true, "handleAdminCreateUser": true},
		"BanUser":       {"handleAdminBanUser": true},
		"SetUserActive": nil,
		"UnbanUser":     {"handleAdminUnbanUser": true},
		"PurgeUser":     {"handleAdminPurgeUser": true, "handleAdminCreateUser": true},
	}
	callers := map[string]map[string]bool{}
	routeHandlers := map[string]string{}
	fset := token.NewFileSet()
	parsed := 0
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
			continue
		}
		file, err := parser.ParseFile(fset, name, nil, 0)
		if err != nil {
			t.Fatalf("parse %s: %v", name, err)
		}
		parsed++
		ast.Inspect(file, func(node ast.Node) bool {
			literal, ok := node.(*ast.BasicLit)
			if ok && literal.Kind == token.STRING && strings.Contains(literal.Value, "/auth/api/v1/admin") {
				t.Errorf("%s exposes direct auth admin path %s", name, literal.Value)
			}
			return true
		})
		for _, decl := range file.Decls {
			fn, ok := decl.(*ast.FuncDecl)
			if !ok || fn.Body == nil || fn.Name == nil {
				continue
			}
			fnName := fn.Name.Name
			ast.Inspect(fn.Body, func(node ast.Node) bool {
				call, ok := node.(*ast.CallExpr)
				if !ok {
					return true
				}
				selector, ok := call.Fun.(*ast.SelectorExpr)
				if !ok {
					return true
				}
				if isAuthMethodCall(selector, "DeleteUser", "BanUser", "SetUserActive", "UnbanUser", "PurgeUser") {
					method := selector.Sel.Name
					if callers[method] == nil {
						callers[method] = map[string]bool{}
					}
					callers[method][fnName] = true
				}
				if isMuxHandleCall(selector) && len(call.Args) == 2 {
					pattern, ok := call.Args[0].(*ast.BasicLit)
					handler, okHandler := call.Args[1].(*ast.SelectorExpr)
					if ok && okHandler && pattern.Kind == token.STRING {
						routeHandlers[unquote(pattern.Value)] = handler.Sel.Name
					}
				}
				return true
			})
		}
	}
	if parsed == 0 {
		t.Fatal("no non-test Go files parsed")
	}
	for method, allowed := range allowedCallers {
		used := callers[method]
		if len(used) == 0 {
			if allowed == nil {
				continue
			}
			t.Errorf("%s is expected to be called from %v", method, allowed)
			continue
		}
		for caller := range used {
			if allowed == nil || !allowed[caller] {
				t.Errorf("%s is called from unexpected handler %s", method, caller)
			}
		}
	}
	expectedRoutes := map[string]string{
		"DELETE /api/admin/users/{sub}":     "handleAdminDeleteUser",
		"POST /api/admin/users/{sub}/ban":   "handleAdminBanUser",
		"POST /api/admin/users/{sub}/unban": "handleAdminUnbanUser",
		"POST /api/admin/users/{sub}/purge": "handleAdminPurgeUser",
	}
	for route, handler := range expectedRoutes {
		if routeHandlers[route] != handler {
			t.Errorf("route %q handler = %q, want %q", route, routeHandlers[route], handler)
		}
	}
	for route := range routeHandlers {
		if strings.Contains(route, "/auth/api/") {
			t.Errorf("unexpected parent-exposed direct auth service route %q", route)
		}
	}
}

func isAuthMethodCall(selector *ast.SelectorExpr, methods ...string) bool {
	inner, ok := selector.X.(*ast.SelectorExpr)
	if !ok {
		return false
	}
	ident, ok := inner.X.(*ast.Ident)
	if !ok || ident.Name != "s" || inner.Sel.Name != "Auth" {
		return false
	}
	for _, method := range methods {
		if selector.Sel.Name == method {
			return true
		}
	}
	return false
}

func isMuxHandleCall(selector *ast.SelectorExpr) bool {
	if selector.Sel.Name != "HandleFunc" {
		return false
	}
	switch target := selector.X.(type) {
	case *ast.Ident:
		return target.Name == "mux"
	case *ast.SelectorExpr:
		ident, ok := target.X.(*ast.Ident)
		return ok && ident.Name == "s" && target.Sel.Name == "mux"
	default:
		return false
	}
}

func unquote(literal string) string {
	return strings.Trim(literal, "\"`")
}

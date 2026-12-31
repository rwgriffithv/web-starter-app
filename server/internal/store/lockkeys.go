package store

import (
	"hash/fnv"
	"strings"
)

// Advisory-lock key table (single owner for the parent app store):
//
// | Class prefix   | Scope                                    | Key derivation                         |
// | -------------- | ---------------------------------------- | -------------------------------------- |
// | startup        | schema DDL initialization                | fixed FNV-1a 64("app:startup")         |
// | gc-leader      | periodic maintenance leader              | fixed FNV-1a 64("app:gc-leader")       |
// | admin-removal  | usable->unusable admin transition gate   | fixed FNV-1a 64("app:admin-removal")   |
//
// Per-object keys use ObjectLockKey(class, object) with a namespaced 64-bit
// FNV-1a hash. Hash collisions are benign false contention only.
//
// Global row-lock order for transactions touching multiple row classes:
//
//	admin_removal_lease -> maintenance_status -> rate_limit_buckets ->
//	message/domain rows sorted by primary key
//
// Row-lock transactions use SET LOCAL lock_timeout = '5s' and
// statement_timeout = '15s' (startup DDL 60s, GC batch 30s). Advisory locks
// are acquired through the bounded dedicated lock reserve, never the query
// pool.
const (
	lockPrefixApp          = "app"
	lockPrefixAdminRemoval = "admin-removal"
	lockPrefixObject       = "app-object"
)

// Fixed advisory lock keys.
var (
	StartupLockKey      = FixedLockKey("startup")
	GCLeaderLockKey     = FixedLockKey("gc-leader")
	AdminRemovalLockKey = FixedLockKey(lockPrefixAdminRemoval)
)

// FixedLockKey derives a stable key for a fixed lock class.
func FixedLockKey(name string) int64 {
	return hash64(lockPrefixApp + ":" + name)
}

// ObjectLockKey derives a namespaced key for a per-object lock.
func ObjectLockKey(class, object string) int64 {
	return hash64(lockPrefixObject + ":" + strings.TrimSpace(class) + ":" + object)
}

func hash64(value string) int64 {
	digest := fnv.New64a()
	_, _ = digest.Write([]byte(value))
	return int64(digest.Sum64())
}

// GlobalRowLockOrder documents the order above for auditing.
const GlobalRowLockOrder = "admin_removal_lease -> maintenance_status -> rate_limit_buckets -> domain rows sorted by primary key"

# TypeScript & Next.js (App Router) Standards

This project uses Next.js App Router with strict TypeScript and a local SQLite database.

All code must follow modern App Router conventions and strictly typed data flows.

Language-level TypeScript standards (compiler settings, runtime validation, discriminated unions, structure, testing) live in `agent-dev-env/rules/typescript-standards.md`. This file covers only Next.js App Router specifics.

---

# 1. Next.js App Router Architecture

## 1.1 Server-First Default

All components are Server Components by default.

Do NOT use `"use client"` unless required for:

- React state (`useState`)
- lifecycle effects (`useEffect`)
- browser-only APIs (e.g. `window`, event listeners)

---

## 1.2 Client Component Boundaries

- `"use client"` must be pushed as low as possible in the component tree
- Prefer leaf-level client components
- Server Components should pass static data via props

Avoid converting entire routes into client components.

---

## 1.3 Colocation

Keep related code close to its route:

- `app/` → routing (`page.tsx`, `layout.tsx`, `route.ts`)
- `components/` → shared UI components
- route-specific components, styles, and tests should be colocated where practical

## 1.4 Optional Data and Streaming

- Primary page data may block the first render. Optional sections must not
  block indefinitely: use a short bound, and stream them in a `Suspense`
  boundary when the bound is long enough to be noticeable.
- Isolate optional data with either a caught, bounded await that renders a
  local unavailable state, or a `Suspense` boundary around an async Server
  Component.
- Never let a failed optional call reach the route error boundary; catch it in
  the component or helper that owns the section.
- Keep the page a Server Component. Do not add `"use client"` only to handle a
  loading or error state.
- A route-level `loading.tsx` is a coarse fallback; add a nested boundary when
  only one section is slow.
- Match the `Suspense` fallback to the final section's dimensions to avoid
  layout shift.

---

# 2. Data Mutation & Server Actions

## 2.1 Server Actions Preferred

Prefer Server Actions over API routes for UI-driven mutations.

Do NOT use `/api/` routes unless required for:

- external system integration
- non-Next.js clients

---

## 2.2 Action Placement

- Server Actions must include `"use server"`
- Place them in dedicated modules (e.g. `actions.ts`)
- Import into Client Components when needed

---

## 2.3 Revalidation

After any mutation:

- use `revalidatePath()` or `revalidateTag()`
- ensure UI reflects updated database state immediately

Never rely on manual refresh for correctness.

---

# 3. SQLite Database Access

## 3.1 Server-Side Only

Database access is restricted to:

- Server Components
- Route Handlers
- Server Actions

Never access SQLite from Client Components.

---

## 3.2 Type-Safe Queries

- Query results must be cast to a strict TypeScript interface
- Each table row should have a corresponding type definition

---

## 3.3 Security

- Always use parameterized queries or a safe query builder
- Never concatenate raw SQL strings
- Treat all external input as untrusted

---

# 4. TypeScript Strictness

## 4.1 No `any`

See `agent-dev-env/rules/typescript-standards.md` §1: `any` is forbidden; use `unknown` with explicit narrowing.

---

## 4.2 Explicit Return Types

Must explicitly type:

- Server Actions
- Route Handlers
- complex utility functions

---

## 4.3 Interfaces vs Types

- `interface` → object shapes (props, DB rows, entities)
- `type` → unions, intersections, utility types

---

## 4.4 Props Typing

Always define a named interface for component props:

```ts id="props-example"
interface ButtonProps {
  label: string;
}
```

Avoid inline prop definitions.

---

# 5. Error Handling

## 5.1 UI Error Boundaries

Use:

* `error.tsx` for route-level errors
* `not-found.tsx` where applicable

---

## 5.2 Server Action Responses

Server Actions should return structured results:

```ts id="action-response"
{
  success: boolean;
  data?: T;
  error?: string;
}
```

Do NOT throw raw errors directly to the client.

---

# 6. Core Principles

* Server-first architecture by default
* Minimal client-side execution
* Database access only on the server
* UI reflects server state via revalidation

---

# 7. Route Scaffolding

## 7.1 Preconditions

- Confirm the route path does not already exist under `app/`.
- Follow the existing `app/` structure and naming; do not introduce a parallel convention.

---

## 7.2 New Route Checklist

1. Create `app/<route>/page.tsx` as a Server Component by default.
2. Add route metadata:

   ```typescript
   export const metadata = { title: "...", description: "..." };
   ```

3. Add `app/<route>/page.test.tsx` (or the project's test convention) proving the page
   renders without crashing.
4. Add `loading.tsx` or `error.tsx` when the route handles slow or sensitive data.
5. Update `app/README.md` or the relevant `docs/` page with the route, purpose, and access.

---

## 7.3 Boundaries

- Do not add `"use client"` unless §1.2 requires it.
- Keep route-specific components, styles, and tests colocated per §1.3.
- Use the project's validation commands; do not assume a test runner.

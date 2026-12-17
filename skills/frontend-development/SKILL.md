---
name: frontend-development
description: Implements frontend changes in React/TypeScript apps on the AWS Cloudscape Design System, using Cloudscape components only. Use when fixing type safety, form patterns or component extraction, or adding UI features. Not for Lambda/DynamoDB backends (use backend-development).
version: 1.1.1
tags: [skill, frontend, react, typescript, cloudscape, forms, implementation]
---

# Frontend Development

## Overview

Implements frontend changes with surgical precision — change only what was asked, and report clear behaviour bugs seen in the code you read. Covers React Hook Form + Zod validation patterns, Cloudscape component compliance, TypeScript type safety, component extraction, and test improvements.

## Usage

Use this skill when:

- Fixing type safety issues (removing `any`, adding explicit types)
- Implementing or fixing form validation patterns
- Extracting reusable components
- Ensuring Cloudscape-only component usage (no native HTML)
- Adding or improving test coverage

## Core Concepts

### Form Architecture

React Hook Form manages form state (not `useState`). Zod handles validation (not manual checks). Sub-components access form via `useFormContext` (no prop drilling). Wizard pages wrap in `FormProvider`.

### Cloudscape-Only Rule

No native HTML elements in UI code. Use `Box` instead of `<div>`/`<span>`, `Input` instead of `<input>`, `Button` instead of `<button>`, `Link` instead of `<a>`, `SpaceBetween` instead of margin/padding.

## Core Principles

**Always read the complete file before making changes.** Change only what was asked. Do not fix unrelated bugs; report each clear behaviour bug in the code you read, with a one-line suggested fix. Pre-existing bugs are reported, not fixed. Prioritise the requested flow and its direct dependencies. Follow established patterns. Maintain backward compatibility.

## Rules

This is the single rule set for frontend code. `frontend-review` checks changes against these rules.

### Form Patterns

- Use React Hook Form — not custom state hooks for form management
- Use Zod for validation — not manual validation logic
- Form sub-components use `useFormContext` — no prop drilling
- Wizard pages wrapped in `FormProvider`
- Use `.refine()` for cross-field validation, not `.transform()`
- Validation and other derived state must refresh when their inputs change; for a cross-field rule, use `deps` or `trigger` to re-validate the dependent field
- Use constraint constants for validation messages — not hardcoded strings

### Cloudscape Compliance

- Only Cloudscape components — no native HTML (`<div>`, `<span>`, `<input>`, `<button>`, `<a>`)
- No inline styles (`style={{}}`)
- `Box` instead of `<div>` or `<span>`
- `SpaceBetween` for spacing — not margin/padding
- `KeyValuePairs` for label-value display
- `FormField` wraps all form inputs with labels
- Fixed column counts in `ColumnLayout` — no dynamic column counts (they cause layout shift)

### Type Safety

- No `any` types in production code
- Explicit types on `useForm<FormType>()` calls
- Use utility types: `Pick<T, K>`, `Omit<T, K>`, `Partial<T>`
- No redundant type assertions

### Component Quality

- Memoize event handlers with `useCallback`
- Add defensive checks for array index access
- No unnecessary wrapper components
- No unused code or imports
- Imperative array building for 3+ conditional items (not ternary chains)

### Testing

- Unit tests for helper functions (100% coverage target)
- Component tests for forms (80%+ coverage target)
- Test assertions check actual values — not just existence
- Tests exercise behaviour, not implementation details such as DOM structure or internal hook calls
- Error states and edge cases tested

## Output Format

For each change, provide:

1. File path
2. Issue (with line numbers)
3. Exact code changes
4. How to verify the fix
5. What else might be affected
6. Out-of-scope observations (not applied): each clear bug outside the request, with its one-line suggested fix

## Quality Gate

**CRITICAL (must fix before done):**

- Code this task added or changed crashes or misbehaves on realistic input
- TypeScript compilation fails
- Tests fail
- Native HTML element used instead of Cloudscape component
- Inline style used (`style={{}}`)
- Form state managed with `useState` instead of React Hook Form

**CRITICAL (blocks approval):**

- `any` type in production code

**IMPORTANT (should fix):**

- Missing explicit type on `useForm` call
- Hardcoded validation message instead of constraint constant
- Event handler not memoized with `useCallback` (causes unnecessary re-renders)
- Dynamic column count in `ColumnLayout`

**SUGGESTION:**

- Could extract repeated form field pattern into reusable RHF wrapper component
- Could strengthen test assertions to check actual error messages
- Could add missing edge case tests

Present findings as: CRITICAL → IMPORTANT → SUGGESTION. Ask: "Fix these issues? [y/n]" about in-scope findings only (out-of-scope observations are reported, never fixed) — unless `scope_confirmed` is true, in which case report all the findings and leave fixing to the caller, without asking.

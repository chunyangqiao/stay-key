# Coding Conventions

## Naming

Use lowercase file names. Separate words with hyphens (`kebab-case`).

- Prefer: `messages.tsx`, `user-menu.tsx`, `use-messages.ts`.
- Avoid: `Messages.tsx`, `userMenu.tsx`, `user_menu.tsx`.

Use kebab-case for TypeScript, TSX, and CSS.

Use `PascalCase` for a React component, class, enum, enum member, or type
name. The component `Messages` lives in `messages.tsx`. Write an enum member
in `PascalCase`, such as `ExportState.Running`.

Use `camelCase` for a function, method, property, or local variable, such as
`getMessages`, `isVisible`, and `setIsVisible`.

Name a hook `useX` and its file `use-x.ts`, such as `useMessages` in
`use-messages.ts`.

Use `UPPER_SNAKE_CASE` for a module-level primitive constant whose value is
fixed, such as `const MAX_EXPORT_ATTEMPTS = 5`. Keep a local binding in
`camelCase`.

A name states what the value is for. Use a whole word, omit a redundant
qualifier, and avoid an obscure abbreviation.

- Prefer `messages` over `messageList` for a collection of messages.
- Prefer `messages.tsx` over `message-list.tsx` for a file that renders a
  collection of messages.
- Use a short action name for a function, such as `getMessages` and
  `sendMessage`.
- When a name would collide with a reserved word, choose another name, such
  as `className`.
- Add a qualifier to distinguish meaning, such as `unreadMessages` and
  `archived-messages.tsx`.

`message-list` is a valid file name. It is not a valid JavaScript or
TypeScript identifier.

## React

Import React as a namespace when the file uses a `React.*` value or type.
Read hooks and types from that namespace, such as `React.useEffect`,
`React.useState`, and `React.ReactNode`. Do not import those members by name.

`jsx` is `react-jsx`. A file that only contains JSX does not import React.

```tsx
import * as React from "react";

type MessagesProps = {
  children: React.ReactNode;
};

export function Messages({ children }: MessagesProps) {
  const [isVisible, setIsVisible] = React.useState(true);

  return (
    <section>
      <button onClick={() => setIsVisible((visible) => !visible)}>Toggle messages</button>
      {isVisible && children}
    </section>
  );
}
```

```tsx
export function Home() {
  return <h1>Stay Key</h1>;
}
```

## Visual

Colour, contrast, and typography in `packages/ui` follow
[DESIGN.md](../../DESIGN.md). It fixes each colour role to a surface and
records the measured ratio, so a pairing that passes on one surface fails on
another.

Read it when a change adds or edits colour, background, or text-size classes
in a screen or component. Review checks every such hunk against it.

## Imports

Separate import groups with a blank line. Use `import type` for a binding
used only as a type, and put that group last. Read a React type from the
namespace, such as `React.ReactNode`, instead of adding a type import.

The paths below are illustrative. They only show how groups are separated.

In sidepanel and background:

1. `react` and `react-dom`.
2. Other third-party packages.
3. Project files.
4. Type-only imports.

```tsx
import * as React from "react";
import { createPortal } from "react-dom";

import { MessageCircle } from "lucide-react";

import { Message } from "./message";

import type { MessageData } from "./types";
```

## Types

Export a declaration only when another module imports it. Do not add a name
to the global scope.

Do not use `any`. Use `unknown` only for a value that has just crossed a
trust boundary, then narrow it.

Represent an absent value with `undefined`. Use `null` when a DOM API returns
`null`, when a component renders nothing, or when an external contract
requires `null`.

## Functions

Declare a top-level function with `function`, and export it as
`export function Popup()`. Do not export an arrow function from a `const`.
The declaration name shows up in a stack trace.

Write a callback as an arrow function. Use `async` and `await` instead of
chaining `Promise.then`.

Use `const` for a binding that is not reassigned and `let` for one that is.
Do not use `var`.

Build a string with a template literal.

Put the body of `if`, `else`, `for`, and `while` in curly braces.

When a function produces no value, exit with `return`, including an early
exit. When it produces a value and has nothing to give, return `undefined`,
unless that absence is `null` for a reason listed under Types.

## Testing

Exercise an injected port's fallback path. When a parameter has a default — a
service URL, clock, id generator, or feature flag — at least one test must run
through that default. Tests that always supply the value leave the production
path unverified.

Extension sync singletons (`chromeDesktopConnection`, `chromeDesktopMigration`)
bind `DEFAULT_DESKTOP_SERVICE_URL`. A test that talks to a harness on an
ephemeral port must inject that URL through `createChromeDesktopConnection(url)`
and `createChromeDesktopMigration(url)`; the singletons otherwise reach the
default port and fail as `unavailable` without submitting anything.

The `ui` package tests run without jest-dom. Assert DOM state through attributes
(`hasAttribute("disabled")`, `getAttribute("aria-disabled")`), not matcher
extensions. Base UI renders a switch as a `span[role="switch"]` carrying
`aria-disabled`, not a native `disabled` attribute.

When asserting that serialized encrypted material lacks a secret substring,
choose numeric fixtures (timestamps, ids) that cannot collide with that
substring: a `cachedAt` of `123456` serializes into the PIN `"123456"` and fails
the assertion by coincidence.

Keep expected values independent when a test verifies a public contract such
as artifact names or protocol wire values. Importing the production constant
into the assertion makes the test unable to detect drift in that constant.

## General

Use a helper that already exists before adding a second implementation.
Import each module once.

Workspace-related scripts must use `scripts/list-workspace-packages.mjs` so
`pnpm-workspace.yaml` remains the authoritative package list. Node scripts must
import protocol values from `@stay-key/protocol/constants` instead of scanning
TypeScript source.

Prefer a named capture group in a regular expression.

Do not use `bind`, `call`, or `apply` to set `this` or to prefill arguments.
Capture the surrounding values with an arrow function or a closure.

## Comments

Write JSDoc on an exported function, type, or class only when the signature
cannot express a constraint the caller must follow. Skip a comment that
repeats the signature.

# Renderer features

Keep components in `components/`, helpers and hooks in `lib/`, and pure types
and reducers in `model.ts`. Keep pure logic independent of React and desktop APIs.
Use `../shared/ui` for reusable widgets and `../shared/lib` for shared utilities.

Store actions live in `state.ts`. Pass them `StoreApi` and compose them in
`../app/store.ts`. Never import another feature's `state.ts`. Use its public
`index.ts` or import the pure `model.ts` directly to avoid a runtime cycle.

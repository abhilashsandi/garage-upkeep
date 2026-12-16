# garage-upkeep

One team's slice: screens, subgraph and a stub backend, for the module `upkeep`.

- Screens are JSON in `screens/`. Run `npm run check` after changing one. Never edit a published version: publish a new one.
- `module*.json` lists every screen, menu entry and flag. A flag a screen uses must be listed there, and start with the module id.
- The graph only adds: add fields, never remove or rename them. Old screen versions may still use them, rollback included. Make a field that may fail nullable, so the rest of the page comes back.
- Business rules live in `service/`, never in the graph or a screen. Check permissions in the graph and again in the service. The business comes from the token, passed to the service as `x-garage-tenant`.
- Share nothing with other teams but contracts: the graph, `contracts/openapi.yaml` and events. Never call their service.
- The platform's packages are in `vendor/`. Update with `npm run platform:update`, never by hand.
- Tests use recorded real answers, never the live NHTSA service.

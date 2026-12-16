# garage-upkeep

The upkeep team's slice of the Garage platform: the module `upkeep`, with safety recalls and service requests.

```
npm install
npm run check            # types, screens and the module file
npm run page:new         # add a screen
npm run docker:dev       # the whole stack with this repo's changes live (run from here or from garage-platform)
npm run publish:local    # publish this repo's schema, modules and screens to a running platform
npm run platform:update  # take new package files from garage-platform
```

| Folder | Holds |
| --- | --- |
| `module*.json` | What each module offers: screens, menu entries, flags |
| `screens/` | JSON screens, each with its query |
| `graph/` | The team's subgraph: `schema.graphql` and resolvers |
| `service/` | The team's stub backend. The business rules live here |
| `contracts/` | `openapi.yaml` for the service |
| `components/` | Your own components (none yet) |

Read `garage-platform/docs/add-a-screen.md` first.

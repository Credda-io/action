# Releasing this action

The release procedure lives with the engine, in the private tree, and not here.

## Why it moved

It described how to build and upload the engine artifact: the layout of the
private repository, which of its files matter and why, the R2 bucket the
artifact is served from, and the wrangler commands that put it there. None of
that is a credential and none of it defeats the digest check in
`engine.lock.json` -- the bucket has no public access, and a runner refuses any
archive whose SHA-256 does not match the lockfile committed beside it.

It was still a map of the thing this repository exists to avoid publishing.
Nobody outside the organisation can act on it, because the engine repository is
private, so publishing it bought a reader nothing and cost a description of the
private tree.

**It is in the git history of this repository, so moving it does not unpublish
it.** Removing it from history means rewriting and force-pushing published
commits, which is a separate decision.

## What is public here, and stays public

Everything a person needs to audit what runs in their CI:

- `action.yml`, every input and what it defaults to.
- `run.mjs` and `launcher/`, the whole download-verify-execute path.
- `engine.lock.json`, the digests the launcher checks the engine against.

The engine is fetched, not vendored, and is verified against those digests
before a line of it runs.

## Vendored: ci-verdict

`vendor/ci-verdict/attribution.js` and `vendor/ci-verdict/payload.js` are
compiled from `Credda-io/ci-verdict` at commit
`ed2010b0f9842fc77ffd01e8f355f9fd944a6fde`, with
that repository's own `tsconfig.build.json` and TypeScript 5.9.3, declarations
and source maps off. They are committed byte for byte as `tsc` wrote them, with
no edits. Only these two of its modules are used: `ci-verdict.mjs` calls
`jobFactsFrom`, `classifyJobOutcome`, `findFailedStep` and
`classifyFailingStep`, and nothing else.

SHA-256:

```
9a3f8dcc4ff586e9cdd0d55b07df47773198901a3d788e7d0f79ac64d08e6e6a  vendor/ci-verdict/attribution.js
6e8607e1eff0db88cae2cfb217f923dff30b592e0fd609ad70bac789068287b7  vendor/ci-verdict/payload.js
```

To refresh: in a ci-verdict checkout at the new commit, run
`npx tsc -p tsconfig.build.json --declaration false --declarationMap false --sourceMap false`,
copy `dist/attribution.js` and `dist/payload.js` here, and update the commit
and digests above. `.github/ci-verdict.test.mjs` checks the digests match.

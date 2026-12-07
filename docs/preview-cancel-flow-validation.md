# Preview cancellation validation

Run the isolated checks before any Preview deployment:

```sh
npm run check
node --test test/okx-demo-execution-ledger.test.js test/okx-demo-cancellation-client.test.js test/okx-demo-execution-http-handler.test.js
```

The cancellation client tests use mocked exchange responses. They do not submit or cancel a real OKX Demo order. A separate authenticated, read-only OKX Demo smoke test and a controlled end-to-end Demo test remain mandatory release gates.

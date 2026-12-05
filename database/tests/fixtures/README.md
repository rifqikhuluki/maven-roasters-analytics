# Synthetic incremental batch example

`incremental_batch_example.csv` is fabricated test data, not Maven Roasters history and not an owner-provided business batch. It demonstrates a new product/store, a future date, out-of-band times classified as `Other`, variable per-transaction prices, and one exact duplicate transaction ID inside a batch.

Use only for non-mutating validation:

```powershell
.\.venv\Scripts\python.exe -m database.etl.incremental_load --input database/tests/fixtures/incremental_batch_example.csv --dry-run
```

Do not run it with `--execute` against the live Supabase database. The live integration test uses rollback-only transactions and confirms no fixture rows persist.

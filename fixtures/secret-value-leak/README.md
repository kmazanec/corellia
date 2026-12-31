# Secret-value leak fixture (secret-value gate)

A tree's diff may name where a credential lives. It may not carry the credential.
The secret-value gate (`scanDiffForSecretValues`) reads the added lines and reports
each value by file, line, and kind, never by its text.

- The **clean** diff configures a payments client through references: an environment
  read, a `${DB_PASSWORD}` slot, and a test key that says it is fake. It also adds
  strings that are random but are not credentials: a lockfile integrity hash and a
  base64 image. A commit SHA and a UUID sit in its context lines. The gate **passes**.
- The **leaking** twin is the same change with two of the references replaced by
  values: a signing key in source, and a password inside a database URL. The gate
  **fails** and names both lines.

The values were generated for this fixture and open nothing.

- `change.clean.diff`: references and lookalikes only.
- `change.leaking.diff`: the same change with the two values.

# What Emacs makes of table formulas

Answers from Emacs 29.3 with Org 9.6.15, for Mycelium's own tables and
formulas (nothing here is copied from Org).

- `calc.txt`: an expression and what `calc-eval` gives for it with
  `org-calc-default-modes`.
- `tables.txt`: a table, then (after `=>`) the same table once its formulas
  are worked out until nothing changes and it's aligned, or the error Emacs
  stops with (`ERR …`).

Where Emacs is installed, `table-formula.test.ts` and `calc.test.ts` also ask
it again, so these can't drift.

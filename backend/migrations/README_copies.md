# Per-copy tracking (accession numbers)

Every physical copy of a book is now a row in `book_copies` with its own
accession number (LIB-000041). `books.copies` is kept as the number of copies
currently on the shelf, so the rest of the app keeps working.

Run order on the server: pull -> `node scripts/migrateCopies.js` -> restart.
If the script reports a permission error, run `001_book_copies.sql` as the
MySQL admin first, then run the script again.

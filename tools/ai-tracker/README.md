# AI regulation tracker: data pipeline

The page at `/ai-tracker/` reads `static/ai-tracker/ai_regulations.json`. That file is
rebuilt by `update.py`, which the GitHub workflow `.github/workflows/ai-tracker.yml`
runs every Monday. When the data change, the workflow commits them and Netlify
redeploys the site.

## Run an update now

GitHub > academic-cv > Actions > "Update AI regulation tracker" > Run workflow.

Or locally (Python 3.9+, no packages needed):

    python3 tools/ai-tracker/update.py

## Correct a record

Edit `overrides.csv`, one row per Federal Register document number
(the number at the end of the Federal Register URL, e.g. `2024-09853`):

    document_number,decision,topics,note
    2024-09853,include,Employment & civil rights;Health care & life sciences,
    2023-12345,exclude,,Mentions AI only in passing

- `include` adds a document the screen missed; `exclude` removes one.
- `topics` (optional) replaces the automatic topics. Use the names shown on the page,
  separated by semicolons.
- The change appears after the next workflow run.

## Change the rules

The search terms, inclusion threshold (`FULLTEXT_MIN_MENTIONS`), stage rules, and topic
keywords are near the top of `update.py`. If you change `AI_PHRASES`, raise
`COUNT_VERSION` by one so cached full-text counts are recomputed.

## Files

- `update.py`: fetch, screen, code, and write the data.
- `overrides.csv`: manual include, exclude, and topic decisions.
- `cache/fulltext_counts.json`: AI-term counts per document, so each full text is read once.
- `static/ai-tracker/`: page script, styles, and the generated JSON and CSV.
- `layouts/ai-tracker/single.html` and `content/ai-tracker.md`: the page itself.

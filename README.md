# Maven Roasters Analytics

Project for descriptive and exploratory analytics of Maven Roasters coffee shop transactions, followed by a local database-driven dashboard. This repository is currently at **INIT-01 — Project Initialization**. No analysis notebook, database integration, or web application has been implemented yet.

## Dataset

The source workbook is preserved at `data/raw/coffee_shop_sales.xlsx`. It is the initial Maven Roasters Coffee Shop Sales dataset, sourced from the [Maven Analytics Data Playground](https://mavenanalytics.io/data-playground/coffee-shop-sales) (a Kaggle copy was also referenced in the planning documents). Keep the original workbook unchanged; future cleaned/derived data belongs under `data/processed/`.

## Planned architecture

Python (Pandas, NumPy, OpenPyXL, Matplotlib, Seaborn, Jupyter) is used for data preparation and analysis. The repository also contains the Next.js App Router / TypeScript application and the Supabase PostgreSQL backend; PostgreSQL is the runtime source of truth and dashboard access is read-only. See `docs/PRD.md` for the active PRD v0.4 requirements, `docs/PRD_Maven_Roasters_Analytics_v0.4.docx` for the formal approved source, and `docs/ROADMAP.md` for task gates.

## Python environment

The project uses a root `.venv` and `analytics/requirements.txt`.

### Windows PowerShell

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r analytics/requirements.txt
```

### macOS / Linux

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r analytics/requirements.txt
```

To choose the project kernel in VS Code, open a notebook and select the Python interpreter at `.venv` (`.venv\Scripts\python.exe` on Windows, `.venv/bin/python` on macOS/Linux). This setup does not start a notebook server or create analysis notebooks.

To register the project-local Jupyter kernel after installing dependencies:

```powershell
python -m ipykernel install --prefix .venv --name maven-roasters-analytics --display-name "Python (Maven Roasters Analytics)"
```

```bash
python -m ipykernel install --prefix .venv --name maven-roasters-analytics --display-name "Python (Maven Roasters Analytics)"
```

Select **Python (Maven Roasters Analytics)** in Jupyter. The kernel specification stays inside the ignored `.venv/` directory.

## Project documents

- `AGENTS.md` — repository instructions and data/architecture constraints
- `docs/PRD.md` — active product requirements, v0.4 transcription
- `docs/PRD_Maven_Roasters_Analytics_v0.4.docx` — formal approved PRD source
- `docs/PRD_Maven_Roasters_Analytics_v0.3.docx` — historical PRD baseline
- `docs/frontend/` — approved frontend design and implementation blueprint
- `docs/ROADMAP.md` — task breakdown and acceptance gates
- `docs/PROGRESS.md` — implementation status and evidence
- `docs/INIT-01.md` — initialization task definition

## Current phase

INIT-01 prepares folders, Git ignore rules, Python/Jupyter dependencies, and this README. The next eligible task is DATA-01 (formal data understanding), only after the INIT-01 gate is verified and explicitly started.

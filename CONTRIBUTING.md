# Contributing to EcoPark Vision

A useful first contribution is a reproducible example of a parking space being counted incorrectly. Documentation fixes, dashboard accessibility improvements and regression tests are welcome too.

## Report a problem

[Search existing issues](https://github.com/Jeevanmgowda/Ecopark-Vision-Smart-Parking/issues) before opening one. Include the dashboard, source mode, public sample name, timestamp or frame, expected occupancy and observed count. For display issues, add your browser and screen size. Keep private footage, license plates, credentials and connection strings out of reports.

## Prepare a local copy

Fork the repository and clone your fork. Install Git LFS before fetching recordings and model files. From the repository root, use Python 3.13 and Node.js 24 to match CI.

```sh
git lfs pull
python -m venv .venv
```

Activate the environment with `.venv\Scripts\Activate.ps1` in PowerShell or `source .venv/bin/activate` in Bash. Then run:

```sh
python -m pip install -r requirements.txt -r backend/requirements.txt
npm ci --prefix frontend
npm run build --prefix frontend
```

Follow the [local prototype guide](docs/LOCAL.md) for the SQLite demo. Use a local test database for integration work. The [CI workflow](.github/workflows/ci.yml) shows the PostgreSQL service and client used for backup tests.

## Check your change

```sh
python -m pytest -q
npm test --prefix frontend
npm run build --prefix frontend
```

For a detection fix, test the same replay before and after the change. For a dashboard fix, check a narrow screen as well as desktop. If a check needs a service you do not have, note the skipped check and the reason.

## Submit a pull request

Create a branch in your fork, keep the change focused and open a pull request against `main`. Link the issue, explain what changed and list the checks you ran. Include a before-and-after example when visual behavior changes. Leave local configuration, database dumps and new model or footage files out of unrelated patches.

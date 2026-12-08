# Third-party source notices

Cipher’s dataset profiling in `src/dtp/pipeline_profiles.py` adapts the
DataFrame summary calculations from `ai_data_science_team/tools/dataframe.py`
and the descriptive statistics workflow in `ai_data_science_team/tools/eda.py`
at revision `4ffeb7f38178aa250917f29b01355f8b89ba809e`.

Source: https://github.com/business-science/ai-data-science-team

The `studio/` folder incorporates the same revision’s agent library, Pipeline
Studio, Explorer, spreadsheet analyst, SQL analyst, sample data, and notebooks.
Cipher renames the package, adapts the app entry points, and adds an active table
handoff. Notebook output and upstream marketing assets are omitted.

The original copyright and permission notice for both integrations is in
`pipeline-profiling-MIT.txt`.

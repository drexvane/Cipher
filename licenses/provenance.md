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

## Tab integrations

- Cipher Analyst uses the agent and Ollama transport features of Rig 0.47.2.
  Cargo pins the release and its dependencies. See the
  [Rig source](https://github.com/0xPlaygrounds/rig), `cipher-analyst-MIT.txt`,
  and `cipher-analyst-dependencies.txt`.
- Cipher Analyst's dataset profile tools use the streaming moments, quartiles,
  and frequency ranking functions from
  [qsv-stats 0.57.1](https://github.com/dathere/qsv-stats). Cargo resolves the
  pinned registry release without importing its Git history. See
  `cipher-dataset-stats-MIT.txt` and `cipher-dataset-stats-dependencies.txt`.
- The Pipeline canvas uses rectangle bounds and inverse coordinate helpers
  adapted from [xyflow](https://github.com/xyflow/xyflow/blob/fc211d90dcdf7cf41d5380d568c09343cd34a4d4/packages/system/src/utils/general.ts).
  The original notice is in `cipher-canvas-MIT.txt`.
- Cipher’s tabular clipboard and Studio CSV export use
  [d3-dsv 3.0.1](https://github.com/d3/d3-dsv/tree/v3.0.1). The browser build
  changes the global export to `CipherDelimited`. The notice is in
  `cipher-delimited-ISC.txt`.
- Workspace and Settings search use the Basic browser module from
  [Fuse.js 7.5.0](https://github.com/krisk/Fuse/releases/tag/v7.5.0), distributed
  as `cipher-match.mjs`. See `cipher-match-Apache-2.0.txt`.
- Charts uses the SVG export API of the existing
  [Plotly.js renderer](https://github.com/plotly/plotly.js). The local bundle
  includes its upstream license header.

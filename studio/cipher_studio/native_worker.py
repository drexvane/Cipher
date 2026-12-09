"""Run one Studio request in the optional agent environment, without a UI server."""
import json
import os
from pathlib import Path
import sys

import pandas as pd
import plotly.io as pio
import sqlalchemy as sql
from langchain_core.messages import HumanMessage
from langchain_openai import ChatOpenAI

from cipher_studio.agents import DataVisualizationAgent, DataWranglingAgent, SQLDatabaseAgent
from cipher_studio.ds_agents import EDAToolsAgent
from cipher_studio.multiagents import PandasDataAnalyst, SQLDataAnalyst
from cipher_studio.provider import nvidia_model, ollama_model
from cipher_studio.team_factory import build_team


def exploration_artifacts(artifacts):
    artifacts = artifacts or {}
    for tool in ("describe_dataset", "visualize_missing", "generate_correlation_funnel", "generate_sweetviz_report"):
        if isinstance(artifacts.get(tool), dict):
            artifacts = {**artifacts, **artifacts[tool]}
    table = None
    for field in ("describe_df", "correlation_data"):
        if field in artifacts:
            table = pd.DataFrame(artifacts[field])
            if not isinstance(table.index, pd.RangeIndex):
                table = table.rename_axis("Metric").reset_index()
            break
    images = [artifacts[key] for key in ("matrix_plot", "bar_plot", "heatmap_plot")
              if isinstance(artifacts.get(key), str)]
    return table, artifacts.get("plotly_figure"), images, artifacts.get("report_html")


def run(request):
    view = request["view"]
    prompt = request["question"]
    model = request["model"]
    provider = request["provider"]
    result = {}
    table = chart = None
    frame = pd.read_parquet("input.parquet")
    database = Path(request.get("database") or "input.sqlite").resolve()
    if view in ("pipelines", "sql") and not database.exists():
        with sql.create_engine("sqlite:///" + database.as_posix()).begin() as connection:
            frame.to_sql("active_table", connection, index=False)
    uri = "sqlite:///" + database.as_uri() + "?mode=ro&uri=true"
    if view == "pipelines":
        team = build_team(provider, model, request.get("key"), None, False, uri, None,
                          False, None, None, None, allow_dtale=False)
        answer = team.invoke({"messages": [HumanMessage(content=prompt)], "data_raw": frame.to_dict()})
        messages = [m for m in answer["messages"] if m.type == "ai" and m.content]
        result["steps"] = [str(m.name or "Supervisor") for m in messages]
        result["text"] = str(messages[-1].content) if messages else ""
        for field in ("feature_data", "data_wrangled", "data_cleaned", "data_sql"):
            if answer.get(field) is not None:
                table = pd.DataFrame(answer[field])
                break
        artifacts = answer.get("artifacts") or {}
        stats, eda_chart, result["images"], result["report"] = exploration_artifacts(answer.get("eda_artifacts"))
        chart = answer.get("viz_graph") or (artifacts.get("eval") or {}).get("plotly_graph") or eda_chart
        if table is None:
            table = stats
    else:
        if provider == "Ollama":
            llm = ollama_model(model, None)
        elif provider == "NVIDIA":
            llm = nvidia_model(model, request.get("key"))
        else:
            llm = ChatOpenAI(model=model, api_key=request.get("key"))
        options = dict(bypass_recommended_steps=True, bypass_explain_code=True)
        if view == "explore":
            agent = EDAToolsAgent(llm, invoke_react_agent_kwargs={"recursion_limit": 10}, allow_dtale=False)
            agent.invoke_agent(prompt, data_raw=frame)
            result.update(text=agent.get_ai_message(markdown=False), steps=agent.get_tool_calls())
            table, chart, result["images"], result["report"] = exploration_artifacts(agent.get_artifacts(as_dataframe=False))
        else:
            visual = DataVisualizationAgent(llm, **options)
            if view == "data":
                agent = PandasDataAnalyst(llm, data_wrangling_agent=DataWranglingAgent(llm, **options),
                                          data_visualization_agent=visual)
                agent.invoke_agent(prompt, frame, max_retries=1)
                table = agent.get_data_wrangled()
                result["code"] = agent.get_data_wrangler_function()
            else:
                engine = sql.create_engine(uri)
                try:
                    database_agent = SQLDatabaseAgent(llm, connection=engine, n_samples=1, **options)
                    agent = SQLDataAnalyst(llm, sql_database_agent=database_agent, data_visualization_agent=visual) if request.get("charts") else database_agent
                    agent.invoke_agent(prompt, max_retries=1)
                    table = agent.get_data_sql()
                    result["code"] = agent.get_sql_query_code()
                finally:
                    engine.dispose()
            chart = agent.get_plotly_graph() if view == "data" or request.get("charts") else None
            if table is None and chart is None:
                raise ValueError("The analyst returned no rows or chart. Try a more specific question.")
    if table is not None:
        table = pd.DataFrame(table)
        result["total"] = len(table)
        preview = table.head(200).copy()
        for col in preview.select_dtypes(include="object"):
            preview[col] = preview[col].map(lambda v: f"[{len(v)} bytes]" if isinstance(v, bytes) else v)
        result["table"] = json.loads(preview.to_json(orient="split", index=False, date_format="iso"))
    if chart is not None:
        result["chart"] = json.loads(chart if isinstance(chart, str) else pio.to_json(chart))
    return result


if __name__ == "__main__":
    request = json.load(sys.stdin)
    try:
        response = run(request)
    except Exception as exc:
        error = str(exc) or type(exc).__name__
        for key in (request.get("key"), os.environ.get("NVIDIA_API_KEY"), os.environ.get("OPENAI_API_KEY")):
            if key:
                error = error.replace(key, "[redacted]")
        response = {"error": error}
    Path("result.json").write_text(json.dumps(response, default=str), encoding="utf-8")

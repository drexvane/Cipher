import sqlalchemy as sql
from langchain_openai import ChatOpenAI
from cipher_studio.provider import ollama_model as create_ollama_model
from cipher_studio.provider import nvidia_model
from cipher_studio.agents.data_loader_tools_agent import DataLoaderToolsAgent
from cipher_studio.agents.data_wrangling_agent import DataWranglingAgent
from cipher_studio.agents.data_cleaning_agent import DataCleaningAgent
from cipher_studio.ds_agents.eda_tools_agent import EDAToolsAgent
from cipher_studio.agents.data_visualization_agent import DataVisualizationAgent
from cipher_studio.agents.sql_database_agent import SQLDatabaseAgent
from cipher_studio.agents.feature_engineering_agent import (
    FeatureEngineeringAgent,
)
from cipher_studio.agents.workflow_planner_agent import WorkflowPlannerAgent
from cipher_studio.ml_agents.h2o_ml_agent import H2OMLAgent
from cipher_studio.ml_agents.mlflow_tools_agent import MLflowToolsAgent
from cipher_studio.ml_agents.model_evaluation_agent import ModelEvaluationAgent
from cipher_studio.multiagents.supervisor_ds_team import make_supervisor_ds_team

DEFAULT_SQL_URL = 'sqlite:///:memory:'


def build_team(
    llm_provider: str,
    model_name: str,
    openai_api_key: str | None,
    ollama_base_url: str | None,
    use_memory: bool,
    sql_url: str,
    checkpointer,
    enable_mlflow_logging: bool,
    mlflow_tracking_uri: str | None,
    mlflow_artifact_root: str | None,
    mlflow_experiment_name: str,
    debug_mode: bool = False,
    allow_dtale: bool = True,
):
    llm_provider = (llm_provider or "OpenAI").strip()
    if llm_provider.lower() == "ollama":
        llm = create_ollama_model(model_name, ollama_base_url)
    elif llm_provider == "NVIDIA":
        llm = nvidia_model(model_name, openai_api_key)
    else:

        def _openai_requires_responses(model: str | None) -> bool:
            model = model.strip().lower() if isinstance(model, str) else ""
            if not model:
                return False
            if "codex" in model:
                return True
            return model in {"gpt-5.1-codex-mini"}

        llm_kwargs: dict[str, object] = {
            "model": model_name,
            "api_key": openai_api_key,
        }
        if _openai_requires_responses(model_name):
            llm_kwargs["use_responses_api"] = True
            llm_kwargs["output_version"] = "responses/v1"
        llm = ChatOpenAI(**llm_kwargs)
    workflow_planner_agent = WorkflowPlannerAgent(llm)
    data_loader_agent = DataLoaderToolsAgent(
        llm, invoke_react_agent_kwargs={"recursion_limit": 4}
    )
    data_wrangling_agent = DataWranglingAgent(llm, log=False)
    data_cleaning_agent = DataCleaningAgent(llm, log=False)
    eda_tools_agent = EDAToolsAgent(llm, log_tool_calls=True, allow_dtale=allow_dtale)
    data_visualization_agent = DataVisualizationAgent(
        llm, log=bool(debug_mode)
    )
    # SQL connection is optional; default to in-memory sqlite to satisfy constructor.
    resolved_sql_url = (sql_url or DEFAULT_SQL_URL).strip() or DEFAULT_SQL_URL
    engine_kwargs: dict = {}
    try:
        url_obj = sql.engine.make_url(resolved_sql_url)
        if str(getattr(url_obj, "drivername", "")).startswith("sqlite"):
            # Use check_same_thread=False so the connection can be reused safely in Streamlit threads.
            engine_kwargs["connect_args"] = {"check_same_thread": False}
    except Exception:
        # Best effort: if URL parsing fails, assume sqlite when it looks like sqlite.
        if resolved_sql_url.lower().startswith("sqlite"):
            engine_kwargs["connect_args"] = {"check_same_thread": False}
    conn = sql.create_engine(resolved_sql_url, **engine_kwargs).connect()
    sql_database_agent = SQLDatabaseAgent(llm, connection=conn, log=False)
    feature_engineering_agent = FeatureEngineeringAgent(llm, log=False)
    h2o_ml_agent = H2OMLAgent(
        llm,
        log=False,
        enable_mlflow=enable_mlflow_logging,
        mlflow_tracking_uri=mlflow_tracking_uri,
        mlflow_artifact_root=mlflow_artifact_root,
        mlflow_experiment_name=mlflow_experiment_name,
    )
    model_evaluation_agent = ModelEvaluationAgent()
    mlflow_tools_agent = MLflowToolsAgent(
        llm, log_tool_calls=True, mlflow_tracking_uri=mlflow_tracking_uri
    )

    team = make_supervisor_ds_team(
        model=llm,
        workflow_planner_agent=workflow_planner_agent,
        data_loader_agent=data_loader_agent,
        data_wrangling_agent=data_wrangling_agent,
        data_cleaning_agent=data_cleaning_agent,
        eda_tools_agent=eda_tools_agent,
        data_visualization_agent=data_visualization_agent,
        sql_database_agent=sql_database_agent,
        feature_engineering_agent=feature_engineering_agent,
        h2o_ml_agent=h2o_ml_agent,
        mlflow_tools_agent=mlflow_tools_agent,
        model_evaluation_agent=model_evaluation_agent,
        checkpointer=checkpointer if use_memory else None,
    )
    return team

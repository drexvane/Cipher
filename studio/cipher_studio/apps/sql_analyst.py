# SQL Database Agent App
# -----------------------

# This app is designed to help you query your SQL database and return data frames that you can interactively inspect and download.

# Imports


import streamlit as st
import sqlalchemy as sql
import pandas as pd
import asyncio

from langchain_community.chat_message_histories import StreamlitChatMessageHistory

from cipher_studio.agents import DataVisualizationAgent, SQLDatabaseAgent
from cipher_studio.multiagents import SQLDataAnalyst
from cipher_studio.handoff import ACTIVE_DATABASE, retain_input
from cipher_studio.provider import choose_model

# * APP INPUTS ----

# MODIFY THIS TO YOUR DATABASE PATH IF YOU WANT TO USE A DIFFERENT DATABASE
DB_OPTIONS = {
    "Northwind sample database": "sqlite:///file:data/northwind.db?mode=ro&uri=true",
}
if ACTIVE_DATABASE.is_file():
    retained_database, _ = retain_input(ACTIVE_DATABASE)
    DB_OPTIONS["Shared Cipher table"] = f"sqlite:///file:{retained_database.as_posix()}?mode=ro&uri=true"

MODEL_LIST = ['gpt-4o-mini', 'gpt-4o']

TITLE = "Cipher SQL Analyst"

# * STREAMLIT APP SETUP ----

st.set_page_config(page_title=TITLE, page_icon="📊", )
st.title(TITLE)

st.markdown("""
Explore the database, then ask questions to generate SQL and download query results.
""")

with st.expander("Example Questions", expanded=False):
    st.write(
        """
        - What tables exist in the database?
        - What are the first 10 rows in the territory table?
        - Aggregate sales for each territory.
        - Aggregate sales by month for each territory.
        """
    )

# * STREAMLIT APP SIDEBAR ----

# Database Selection

db_option = st.sidebar.selectbox(
    "Select a Database",
    list(DB_OPTIONS.keys()),
)

st.session_state["PATH_DB"] = DB_OPTIONS.get(db_option)

sql_engine = sql.create_engine(st.session_state["PATH_DB"], poolclass=sql.pool.NullPool)

with sql_engine.connect() as connection:
    if db_option == "Shared Cipher table":
        st.subheader("Shared Cipher table")
        st.dataframe(pd.read_sql_query("SELECT * FROM active_table LIMIT 100", connection))
    else:
        st.caption("Tables in Northwind")
        st.write(", ".join(sql.inspect(connection).get_table_names()))

llm = choose_model("sql_analyst", MODEL_LIST)

# * STREAMLIT

# Set up memory
msgs = StreamlitChatMessageHistory(key="langchain_messages")
if len(msgs.messages) == 0:
    msgs.add_ai_message("How can I help you?")

# Initialize dataframe storage in session state
if "dataframes" not in st.session_state:
    st.session_state.dataframes = []
if "sql_charts" not in st.session_state:
    st.session_state.sql_charts = {}

# Function to display chat messages including Plotly charts and dataframes
def display_chat_history():
    for i, msg in enumerate(msgs.messages):
        with st.chat_message(msg.type):
            if "DATAFRAME_INDEX:" in msg.content:
                df_index = int(msg.content.split("DATAFRAME_INDEX:")[1])
                st.dataframe(st.session_state.dataframes[df_index])
                if df_index in st.session_state.sql_charts:
                    st.plotly_chart(st.session_state.sql_charts[df_index])
            else:
                st.write(msg.content)

# Render current messages from StreamlitChatMessageHistory
display_chat_history()

if llm is None:
    st.info("Choose an Ollama model or enter an OpenAI API key to use chat.")
    st.stop()

# Create the SQL Database Agent
sql_db_agent = SQLDatabaseAgent(
    model = llm,
    connection=sql_engine,
    n_samples=1,
    log = False,
    bypass_recommended_steps=True,
)
use_charts = st.checkbox("Allow charts in answers", value=False)
analyst = (
    SQLDataAnalyst(llm, sql_database_agent=sql_db_agent, data_visualization_agent=DataVisualizationAgent(llm))
    if use_charts else sql_db_agent
)

# Handle the question async
async def handle_question(question):
    await analyst.ainvoke_agent(
        user_instructions=question,
    )
    return analyst


if question := st.chat_input("Enter your question here:", key="query_input"):

    with st.spinner("Thinking..."):

        st.chat_message("human").write(question)
        msgs.add_user_message(question)

        # Run the app
        error_occured = False
        try:
            result = asyncio.run(handle_question(question))
        except Exception as e:
            error_occured = True
            print(e)

            response_text = f"""
            I'm sorry. I am having difficulty answering that question. You can try providing more details and I'll do my best to provide an answer.

            Error: {e}
            """
            msgs.add_ai_message(response_text)
            st.chat_message("ai").write(response_text)
            st.error(f"Error: {e}")

        # Generate the Results
        if not error_occured:

            sql_query = result.get_sql_query_code()
            response_df = result.get_data_sql()

            if sql_query and response_df is not None:
                response_df = pd.DataFrame(response_df)

                # Store the SQL
                response_1 = f"### SQL Results:\n\nSQL Query:\n\n```sql\n{sql_query}\n```\n\nResult:"

                # Store the forecast df and keep its index
                df_index = len(st.session_state.dataframes)
                st.session_state.dataframes.append(response_df)
                chart = result.get_plotly_graph() if use_charts else None
                if chart is not None:
                    st.session_state.sql_charts[df_index] = chart

                # Store response
                msgs.add_ai_message(response_1)
                msgs.add_ai_message(f"DATAFRAME_INDEX:{df_index}")

                # Write Results
                st.chat_message("ai").write(response_1)
                st.dataframe(response_df)
                if chart is not None:
                    st.plotly_chart(chart)
            else:
                message = "The SQL agent returned no result. Check the database and try a more specific question."
                msgs.add_ai_message(message)
                st.chat_message("ai").write(message)

"""The local Cipher Studio application."""

import streamlit as st

st.set_page_config(page_title="Cipher Studio", layout="wide")
st.navigation({
    "Cipher Studio": [
        st.Page("apps/pipeline.py", title="Pipeline Studio", url_path="pipelines", default=True),
        st.Page("apps/explore.py", title="Data Explorer", url_path="explore"),
        st.Page("apps/data_analyst.py", title="Data Analyst", url_path="data"),
        st.Page("apps/sql_analyst.py", title="SQL Analyst", url_path="sql"),
    ],
}).run()

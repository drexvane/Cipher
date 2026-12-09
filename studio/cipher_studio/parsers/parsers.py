# ***
# Parsers

from langchain_core.output_parsers import BaseOutputParser

import re
from textwrap import dedent

# Python Parser for output standardization
class PythonOutputParser(BaseOutputParser):
    def parse(self, text: str):
        fences = re.findall(r"```(?:python|py)?[ \t]*\r?\n(.*?)```", text, re.IGNORECASE | re.DOTALL)
        for block in fences:
            code = dedent(block).strip()
            if re.search(r"(?m)^(?:async\s+)?def\s+\w+\s*\(", code):
                return code
        return dedent(fences[-1] if fences else text).strip()

# SQL Parser for output standardization
class SQLOutputParser(BaseOutputParser):
    def parse(self, text: str):
        answer = text.rsplit("</think>", 1)[-1].strip()
        blocks = re.findall(r"```(?:sql)?[ \t]*\r?\n(.*?)```", answer, re.IGNORECASE | re.DOTALL)
        for block in reversed(blocks):
            if re.match(r"\s*(?:SELECT|WITH|--|/\*)", block, re.IGNORECASE):
                return block.strip()
        return re.sub(r"^SQLQuery:\s*", "", answer, flags=re.IGNORECASE)

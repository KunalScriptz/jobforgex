"""Rule-based escaping and the compile -> repair chain. pdflatex itself is only used where installed."""
import shutil
import subprocess
import uuid

import pytest

from app.services import ai as ai_service
from app.services import latex_repair
from app.services.latex_text import escape_stray_specials

PRE = "\\documentclass{article}\n\\newcommand{\\resumeItem}[1]{\\item \\normalsize {#1}}\n\\begin{document}\n\\begin{itemize}\n"
POST = "\n\\end{itemize}\n\\end{document}\n"


def doc(body):
    return PRE + body + POST


@pytest.mark.parametrize("body, fixed", [
    (r"\resumeItem{Cut costs by 40%}", r"\resumeItem{Cut costs by 40\%}"),
    (r"\resumeItem{Saved $2M with APIs, and RAG.}", r"\resumeItem{Saved \$2M with APIs, and RAG.}"),
    (r"\resumeItem{Grew from $2M to $5M}", r"\resumeItem{Grew from \$2M to \$5M}"),
    (r"\resumeItem{R&D in C# and Q&A}", r"\resumeItem{R\&D in C\# and Q\&A}"),
    (r"\resumeItem{A high % of users}", r"\resumeItem{A high \% of users}"),
])
def test_escapes_text(body, fixed):
    assert escape_stray_specials(doc(body)) == doc(fixed)


@pytest.mark.parametrize("body", [
    r"\resumeItem{Already 40\% and \$2M and R\&D}",
    r"\item A $|$ B $\sim$40 $x^2$ $5$ items",
    r"\begin{tabular}{l@{}r} a & b \\ \end{tabular}",
    "% a whole-line comment with $ and }",
    r"\vspace{-7pt}% trailing comment",
    r"\href{https://x.test/a#b}{link}",
])
def test_leaves_valid_latex_alone(body):
    assert escape_stray_specials(doc(body)) == doc(body)


def _pdflatex(tmp_path, source):
    (tmp_path / "m.tex").write_text(source, "utf8")
    p = subprocess.run(["pdflatex", "-interaction=nonstopmode", "-halt-on-error", "m.tex"], cwd=tmp_path,
                       capture_output=True, text=True, errors="replace", timeout=60)
    return p.returncode == 0, p.stdout


@pytest.mark.skipif(not shutil.which("pdflatex"), reason="needs pdflatex")
@pytest.mark.parametrize("body, error", [
    (r"\resumeItem{Cut costs by 40%}", "File ended while scanning use of \\resumeItem"),
    (r"\resumeItem{Saved $2M with APIs, and retrieval-augmented generation.}", "Extra }, or forgotten $"),
])
def test_reported_errors_reproduce_and_are_repaired(tmp_path, body, error):
    ok, log = _pdflatex(tmp_path, doc(body))
    assert not ok and error in log
    ok, log = _pdflatex(tmp_path, escape_stray_specials(doc(body)))
    assert ok, log[-800:]


# --------------------------------------------------------------------------- the chain
USER = {"user_id": str(uuid.uuid4()), "role": "user"}
USAGE = dict(model_name="m", input_tokens=1, output_tokens=1, total_tokens=2, input_cost=0, output_cost=0, total_cost=0)


@pytest.fixture
def chain(monkeypatch):
    """compile_latex accepts only sources in `good`; the AI answers with `answer`."""
    state = {"good": set(), "answer": None, "ai_calls": 0, "error": "Compile failed (400): ! boom", "logged": 0}

    async def compile_latex(source):
        return (True, b"%PDF") if source in state["good"] else (False, state["error"])

    async def call_ai(name, vars, purpose):
        state["ai_calls"] += 1
        return {**USAGE, "content": state["answer"]}

    async def no_op(*a, **k):
        return None

    async def log(*a, **k):
        state["logged"] += 1

    monkeypatch.setattr(ai_service, "compile_latex", compile_latex)
    monkeypatch.setattr(ai_service, "call_ai", call_ai)
    monkeypatch.setattr(ai_service, "check_ai_budget", no_op)
    monkeypatch.setattr(ai_service, "log_ai_cost", log)
    return state


async def _run(source):
    return await latex_repair.compile_or_repair(None, source, workspace_id=uuid.uuid4(), user=USER, job_id=None)


@pytest.mark.asyncio
async def test_escaping_fix_needs_no_ai(chain):
    fixed = doc(r"\resumeItem{Cut costs by 40\%}")
    chain["good"] = {fixed}
    assert await _run(doc(r"\resumeItem{Cut costs by 40%}")) == (True, b"%PDF", fixed)
    assert chain["ai_calls"] == 0


@pytest.mark.asyncio
async def test_ai_fix_is_kept_when_it_compiles_and_keeps_the_text(chain):
    fixed = doc(r"\resumeItem{Built APIs for payments}").strip()
    chain.update(good={fixed}, answer="```latex\n" + fixed + "\n```")
    assert await _run(doc(r"\resumeItem{Built APIs for payments")) == (True, b"%PDF", fixed)
    assert chain["logged"] == 1


@pytest.mark.asyncio
async def test_ai_fix_that_rewrites_the_resume_is_discarded(chain):
    broken, rewritten = doc(r"\resumeItem{Built APIs for payments"), doc(r"\resumeItem{Led a team of 50}").strip()
    chain.update(good={rewritten}, answer=rewritten)
    ok, error, source = await _run(broken)
    assert not ok and "boom" in error and source == broken


@pytest.mark.asyncio
async def test_compile_server_down_never_calls_ai(chain):
    chain["error"] = "Compile request failed: connection refused"
    ok, _, _ = await _run(doc(r"\resumeItem{40%}"))
    assert not ok and chain["ai_calls"] == 0

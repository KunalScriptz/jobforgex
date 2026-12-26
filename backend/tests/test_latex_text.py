import shutil
import subprocess

import pytest

from app.services.latex_text import pdflatex_safe


def test_the_characters_that_broke_a_resume():
    assert pdflatex_safe("models on an on\u2011prem NVIDIA\u202fH100 cluster") == "models on an on-prem NVIDIA H100 cluster"


def test_plain_and_accented_text_is_untouched():
    for text in (r"\item 40\% faster & cheaper~\cite{x}", "Zoë Müller – résumé “quoted” Łódź"):
        assert pdflatex_safe(text) == text


def test_full_width_syntax_characters_stay_text():
    assert pdflatex_safe("50\uff05 R\uff06D") == r"50\% R\&D"


NASTY = (
    "a\u202fb\u2009c\u2011d\u200be\ufefff\u2212g \u2265 5 \u2264 6 \u2248 7 \u2192 x \u25cf y \u2713 \U0001f680 "
    "\u20b9500 \ufb01t \u03bcs 50\uff05 cafe\u0301 \u201cq\u201d \u2013 \u2014 \u2026 \u2022 \u20ac \u2122"
)


@pytest.mark.skipif(not shutil.which("pdflatex"), reason="needs pdflatex")
def test_pdflatex_compiles_the_cleaned_source(tmp_path):
    def compiles(body: str) -> bool:
        (tmp_path / "m.tex").write_text("\\documentclass{article}\\begin{document}" + body + "\\end{document}", "utf8")
        return subprocess.run(["pdflatex", "-interaction=nonstopmode", "-halt-on-error", "m.tex"],
                              cwd=tmp_path, capture_output=True, timeout=60).returncode == 0

    assert not compiles("NVIDIA\u202fH100")  # the reported failure
    assert compiles(pdflatex_safe(NASTY))

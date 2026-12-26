"""Make LaTeX source safe for pdflatex.

AI models (and text pasted from the web) slip in typographic Unicode such as U+202F narrow
no-break spaces or U+2011 non-breaking hyphens. pdflatex aborts on any character it has no
definition for, so one invisible space loses the whole resume.
"""

import unicodedata

_REPLACEMENTS = {
    # hyphens / minus
    "\u2010": "-", "\u2011": "-", "\u2012": "--", "\u2015": "---", "\u2212": "-", "\ufe63": "-", "\uff0d": "-",
    # line / paragraph separators
    "\u2028": "\n", "\u2029": "\n\n",
    # primes and slashes
    "\u2032": "'", "\u2033": "''", "\u2044": "/", "\u2215": "/",
    # bullets and check marks
    "\u25cf": r"\textbullet{}", "\u25aa": r"\textbullet{}", "\u25e6": r"\textbullet{}", "\u2023": r"\textbullet{}",
    "\u2043": "-", "\u2713": "", "\u2714": "",
    # maths and arrows
    "\u2248": r"\ensuremath{\approx}", "\u2260": r"\ensuremath{\neq}", "\u2261": r"\ensuremath{\equiv}",
    "\u2264": r"\ensuremath{\leq}", "\u2265": r"\ensuremath{\geq}", "\u221e": r"\ensuremath{\infty}",
    "\u223c": r"\ensuremath{\sim}", "\u2190": r"\ensuremath{\leftarrow}", "\u2192": r"\ensuremath{\rightarrow}",
    "\u2191": r"\ensuremath{\uparrow}", "\u2193": r"\ensuremath{\downarrow}", "\u2194": r"\ensuremath{\leftrightarrow}",
    "\u21d2": r"\ensuremath{\Rightarrow}",
    "\u03b1": r"\ensuremath{\alpha}", "\u03b2": r"\ensuremath{\beta}", "\u03bb": r"\ensuremath{\lambda}",
    "\u03bc": r"\ensuremath{\mu}", "\u03c3": r"\ensuremath{\sigma}", "\u0394": r"\ensuremath{\Delta}",
    # currency
    "\u20b9": "Rs. ",
}


def pdflatex_safe(source: str) -> str:
    """Swap characters pdflatex cannot typeset for equivalents it can; everything else, accented
    letters included, is left alone."""
    if source.isascii():
        return source
    out: list[str] = []
    for ch in unicodedata.normalize("NFC", source):
        if ch in _REPLACEMENTS:
            out.append(_REPLACEMENTS[ch])
        elif ord(ch) <= 0xFF:
            out.append("" if ch == "\u00ad" else ch)  # Latin-1 works, minus the soft hyphen
        else:
            category = unicodedata.category(ch)
            if category == "Zs":  # every exotic space, e.g. U+202F
                out.append(" ")
            elif category == "Cf" or 0xFE00 <= ord(ch) <= 0xFE0F:  # zero-width marks, emoji selectors
                continue
            elif ord(ch) >= 0x1F000 or 0x2600 <= ord(ch) <= 0x27BF:  # emoji and dingbats
                continue
            elif 0xFB00 <= ord(ch) <= 0xFB06 or 0xFF01 <= ord(ch) <= 0xFF5E:  # ligatures, full-width forms
                plain = unicodedata.normalize("NFKC", ch)
                # A full-width % or & is text; its ASCII twin would be LaTeX syntax.
                out.append("\\" + plain if plain in "%&#$_{}" else "" if plain in "\\^~" else plain)
            else:
                out.append(ch)
    return "".join(out)

"""Read proposal text without executing HTML, CSS or external requests."""
import sys
from html.parser import HTMLParser
from pathlib import Path


class ProposalText(HTMLParser):
    hidden_tags = {"style", "script", "head", "template", "svg"}
    block_tags = {"br", "p", "div", "section", "article", "li", "h1", "h2",
                  "h3", "h4", "tr", "td", "th", "header", "footer"}

    def __init__(self):
        super().__init__()
        self.hidden = []
        self.parts = []

    def handle_starttag(self, tag, attrs):
        if tag in self.hidden_tags:
            self.hidden.append(tag)
        if not self.hidden and tag in self.block_tags:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if self.hidden:
            if tag == self.hidden[-1]:
                self.hidden.pop()
            return
        if tag in self.block_tags:
            self.parts.append("\n")

    def handle_data(self, data):
        if not self.hidden:
            self.parts.append(data)


parser = ProposalText()
parser.feed(Path(sys.argv[1]).read_text(encoding="utf-8-sig", errors="replace"))
print("\n".join(line.strip() for line in "".join(parser.parts).splitlines() if line.strip())[:24000])

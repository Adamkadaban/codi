"""Anchors the environment rules in a generated security policy (stdin to stdout).

Older guests match these patterns anywhere in a string, so "HOSTNAME=.+" would let the host smuggle in
NODE_OPTIONS and run its own code. Anchoring is harmless on guests that already do it themselves.
"""

import re
import sys

RULE = re.compile(r'\{"pattern":"((?:[^"\\]|\\.)*)","required":(true|false),"strategy":"re2"\}')


def anchor(match: re.Match[str]) -> str:
    pattern, required = match.groups()
    return f'{{"pattern":"^(?:{pattern})$","required":{required},"strategy":"re2"}}'


policy, count = RULE.subn(anchor, sys.stdin.read())
if count == 0 or policy.count('"strategy":"re2"') != count:
    sys.exit("The policy format changed; environment rules could not be anchored")
sys.stdout.write(policy)

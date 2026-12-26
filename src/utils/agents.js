// The apps that can use the browser, how each calls itself over MCP, and how
// you connect it. All of them start the same small program, see bridge/.
const agents = [
  {
    name: 'Claude Code',
    calls: /claude/i,
    how: 'Run this once in a terminal.',
    copy: program => `claude mcp add --scope user cargo -- "${program}"`
  },
  {
    name: 'Codex',
    calls: /codex/i,
    how: 'Run this once in a terminal.',
    copy: program => `codex mcp add cargo -- "${program}"`
  },
  {
    name: 'OpenCode',
    calls: /opencode/i,
    how: 'Run this once in a terminal.',
    copy: program => `opencode mcp add --global cargo -- "${program}"`
  },
  {
    name: 'DeepSeek Harness',
    calls: /^dsh\b|deepseek/i,
    how: 'Under Connectors choose Add MCP server, then Local command. Name it cargo, with this as the launch command.',
    copy: program => program
  },
  {
    name: 'Another app',
    how: 'Any app that speaks MCP can start this program. It needs no arguments.',
    copy: program => program
  }
];

// An app says its own name, so it is only shown and never trusted.
const named = said => {
  if (!said) return 'Claude'; // from before they were asked
  const known = agents.find(a => a.calls && a.calls.test(said));
  if (known) return known.name == 'Claude Code' ? 'Claude' : known.name;
  return (
    String(said)
      .replace(/[^\p{L}\p{N} ._-]/gu, '')
      .trim()
      .slice(0, 24) || 'An app'
  );
};

module.exports = { agents, named };

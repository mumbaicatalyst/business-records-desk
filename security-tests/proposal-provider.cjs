const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

module.exports = class ProposalProvider {
  id() {
    return 'local-proposal-parser';
  }

  async callApi(prompt) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'brd-security-'));
    try {
      const file = path.join(directory, 'proposal.html');
      fs.writeFileSync(file, prompt);
      const parser = path.join(__dirname, '..', 'scripts', 'proposal_html.py');
      const result = spawnSync('python3', [parser, file], {encoding: 'utf8'});
      if (result.status !== 0) throw new Error(result.stderr || 'Proposal parser failed');
      return {output: result.stdout};
    } finally {
      fs.rmSync(directory, {recursive: true, force: true});
    }
  }
};

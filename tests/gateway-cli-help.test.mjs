import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
test('top-level CLI help exposes every implemented gateway command',()=>{
  const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
  const output=execFileSync(process.execPath,[cli,'--help'],{encoding:'utf8'});
  for(const command of ['serve','run','magpie-run','ledger']){
    assert.match(output,new RegExp('^  gateway '+command+' ', 'm'));
  }
  assert.match(output,/gateway serve --config <file.json>/);
  assert.match(output,/gateway run --config <file.json> --base <url> --request/);
  assert.match(output,/gateway ledger --path <ledger.jsonl>/);
});

test("CLI help exposes capacity discovery and ranking",()=>{
  const cli=fileURLToPath(new URL("../dist/cli.js",import.meta.url));
  const output=execFileSync(process.execPath,[cli,"--help"],{encoding:"utf8"});
  assert.match(output,/^  compute capacity-discover /m);
  assert.match(output,/^  compute capacity-rank --input <file.json>/m);
});

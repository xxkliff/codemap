import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { outputFiles } = await build({
  stdin: {
    contents: `export { buildAskPrompt, detectPythonSymbol, formatLineLocation } from './src/code-context-menu.jsx';`,
    resolveDir: fileURLToPath(new URL('../', import.meta.url)),
  },
  bundle: true,
  format: 'cjs',
  jsx: 'automatic',
  platform: 'node',
  write: false,
});
const compiled = { exports: {} };
new Function('require', 'module', 'exports', outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
const { buildAskPrompt, detectPythonSymbol, formatLineLocation } = compiled.exports;

const samplePython = [
  'import hmac',
  '',
  'class SigningAlgorithm:',
  '    def get_signature(self, key, value):',
  '        raise NotImplementedError()',
  '',
  '    def verify_signature(self, key, value, sig):',
  '        return hmac.compare_digest(sig, self.get_signature(key, value))',
].join('\n');

test('detectPythonSymbol identifies selected class or enclosing Class.method', () => {
  assert.equal(detectPythonSymbol(samplePython, 3, 8), 'SigningAlgorithm');
  assert.equal(detectPythonSymbol(samplePython, 7, 8), 'SigningAlgorithm.verify_signature');
  assert.equal(detectPythonSymbol(samplePython, 8, 8), 'SigningAlgorithm.verify_signature');
  assert.equal(detectPythonSymbol(samplePython, 1, 1), '');
});

test('buildAskPrompt produces compact token-efficient references without pasting code', () => {
  assert.equal(formatLineLocation('src/signer.py', 3, 8), 'src/signer.py:3–8');
  assert.equal(formatLineLocation('src/signer.py', 8, 8), 'src/signer.py:8');

  const pyClass = buildAskPrompt({ path: 'src/itsdangerous/signer.py', sourceText: samplePython, startLine: 3, endLine: 8 });
  assert.equal(pyClass.prompt, 'Объясни `SigningAlgorithm` (`src/itsdangerous/signer.py:3–8`)');

  const pyMethod = buildAskPrompt({ path: 'src/itsdangerous/signer.py', sourceText: samplePython, startLine: 8, endLine: 8 });
  assert.equal(pyMethod.prompt, 'Объясни `SigningAlgorithm.verify_signature` (`src/itsdangerous/signer.py:8`)');

  const toml = buildAskPrompt({ path: 'pyproject.toml', sourceText: '[project]\nname = "x"', startLine: 1, endLine: 2 });
  assert.equal(toml.prompt, 'Объясни `pyproject.toml:1–2`');
});

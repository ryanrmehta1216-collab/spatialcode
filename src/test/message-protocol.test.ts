import * as assert from 'assert';
import {
  isAudioCueMessage,
  parseAudioConfigPayload,
  parseBooleanPayload,
  parseNumberPayload,
} from '../message-protocol';

suite('message-protocol runtime validation', () => {
  test('accepts a well-formed audio cue', () => {
    assert.ok(
      isAudioCueMessage({
        scopeDepth: 2,
        language: 'python',
        nodeType: 'function_definition',
        scopeChanged: true,
        lineNumber: 12,
        constructLabel: 'function',
        constructName: 'fetch',
        constructFamily: 'function',
        speechText: 'Calls fetch.',
        narrate: true,
      })
    );
  });

  test('rejects non-objects', () => {
    assert.ok(!isAudioCueMessage(null));
    assert.ok(!isAudioCueMessage(undefined));
    assert.ok(!isAudioCueMessage('string'));
    assert.ok(!isAudioCueMessage(42));
  });

  test('rejects cues with missing or mistyped fields (bundle-drift guard)', () => {
    const base = {
      scopeDepth: 2,
      language: 'python',
      nodeType: 'function_definition',
      scopeChanged: true,
      lineNumber: 12,
      constructLabel: 'function',
      constructName: 'fetch',
      constructFamily: 'function',
      speechText: 'Calls fetch.',
      narrate: true,
    };
    assert.ok(!isAudioCueMessage({ ...base, scopeDepth: '2' }), 'depth');
    assert.ok(!isAudioCueMessage({ ...base, narrate: 1 }), 'narrate');
    assert.ok(!isAudioCueMessage({ ...base, constructFamily: 7 }), 'family');
    assert.ok(!isAudioCueMessage({ ...base, speechText: undefined }), 'speech');
    assert.ok(!isAudioCueMessage({ ...base, lineNumber: null }), 'line');
  });

  test('parseBooleanPayload only accepts true/false strings', () => {
    assert.strictEqual(parseBooleanPayload('true', false), true);
    assert.strictEqual(parseBooleanPayload('false', true), false);
    assert.strictEqual(parseBooleanPayload('yes', true), true); // fallback
    assert.strictEqual(parseBooleanPayload(undefined, false), false);
    assert.strictEqual(parseBooleanPayload(42, true), true);
  });

  test('parseNumberPayload falls back on unparsable input', () => {
    assert.strictEqual(parseNumberPayload('0.7', 0.3), 0.7);
    assert.strictEqual(parseNumberPayload('abc', 0.3), 0.3);
    assert.strictEqual(parseNumberPayload(undefined, 1), 1);
    assert.ok(Number.isNaN(parseNumberPayload('NaN', 0.3)) === false); // finite only
  });

  test('parseAudioConfigPayload parses valid JSON with unit conversion', () => {
    const out = parseAudioConfigPayload(
      '{"volume":0.2,"baseFrequency":440,"frequencyDropPerLevel":120,"cueDurationMs":200}'
    );
    assert.strictEqual(out.volume, 0.2);
    assert.strictEqual(out.baseFrequency, 440);
    assert.strictEqual(out.frequencyDropPerLevel, 120);
    assert.strictEqual(out.cueDuration, 0.2); // ms → seconds
  });

  test('parseAudioConfigPayload ignores non-finite fields', () => {
    const out = parseAudioConfigPayload(
      '{"volume":"loud","baseFrequency":null,"cueDurationMs":Infinity}'
    );
    assert.deepStrictEqual(out, {});
  });

  test('parseAudioConfigPayload never throws on garbage', () => {
    assert.deepStrictEqual(parseAudioConfigPayload('{broken'), {});
    assert.deepStrictEqual(parseAudioConfigPayload('42'), {});
    assert.deepStrictEqual(parseAudioConfigPayload(undefined), {});
  });
});

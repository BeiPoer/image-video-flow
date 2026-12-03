import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults, validateSettings } from '../model-settings.js';

test('text configuration stays optional and independent of image and video settings', () => {
  const current = { ...defaults, OPENAI_API_KEY: 'image-key', SEEDANCE_API_KEY: 'video-key' };
  assert.equal(validateSettings({ TEXT_MODEL: '', TEXT_API_KEY: '' }, current).TEXT_MODEL, '');
  const saved = validateSettings({ TEXT_API_TYPE: 'openai', TEXT_BASE_URL: 'https://text.example.test/v1///', TEXT_MODEL: ' text-model ', TEXT_API_KEY: 'text-key' }, current);
  assert.equal(saved.TEXT_BASE_URL, 'https://text.example.test/v1');
  assert.equal(saved.TEXT_MODEL, 'text-model');
  assert.equal(saved.TEXT_API_KEY, 'text-key');
  assert.equal(saved.OPENAI_API_KEY, 'image-key');
  assert.equal(saved.SEEDANCE_API_KEY, 'video-key');
  assert.equal(validateSettings({ TEXT_API_KEY: '' }, saved).TEXT_API_KEY, 'text-key');
  assert.equal(validateSettings({ CLEAR_TEXT_API_KEY: true, TEXT_MODEL: '' }, saved).TEXT_API_KEY, '');
  assert.equal(validateSettings({ TEXT_BASE_URL: 'http://localhost:8080/v1' }, current).TEXT_BASE_URL, 'http://localhost:8080/v1');
});

test('text configuration rejects unsupported types, prices, invalid credentials and incomplete setup', () => {
  for (const input of [
    { TEXT_API_TYPE: 'anthropic' },
    { TEXT_PRICE: '1' },
    { TEXT_BASE_URL: 'http://remote.example/v1' },
    { TEXT_BASE_URL: 'https://example.test/v1?key=secret' },
    { TEXT_MODEL: 'model with spaces' },
    { TEXT_MODEL: 'x'.repeat(201) },
    { TEXT_MODEL: 'text-model', TEXT_API_KEY: 'bad key' },
    { TEXT_API_KEY: 'text-key' },
    { TEXT_MODEL: 'text-model', TEXT_API_KEY: 'text-key', CLEAR_TEXT_API_KEY: true },
    { CLEAR_TEXT_API_KEY: 'true' },
  ]) assert.throws(() => validateSettings(input, { ...defaults }), { status: 400 });
  assert.throws(() => validateSettings({ TEXT_MODEL: '' }, { ...defaults, TEXT_MODEL: 'existing', TEXT_API_KEY: 'existing-key' }), { status: 400 });
});

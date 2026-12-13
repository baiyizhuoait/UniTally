import { afterEach, expect, it, vi } from 'vitest';
import { callOllama } from '@/lib/aiParse';
import { installLocalProfile, loadAiConfig, loadAiConfigByProvider, saveAiConfig, clearAiConfig, saveAiParseMode, loadAiParseMode } from '@/lib/aiConfig';
import { DEFAULT_SCREENSHOT_CONFIG, loadScreenshotConfig, parseScreenshot } from '@/lib/screenshotParse';

const cfg = { provider: 'ollama' as const, baseUrl: 'http://127.0.0.1:18767', model: 'qwen4:35b-a3b-iq2-xxs' };
const vision = { ...DEFAULT_SCREENSHOT_CONFIG, apiKey: 'test-only' };
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

it('applies a local profile once and keeps later preferences and cloud profiles', () => {
  const cloud = { provider: 'openai_compatible' as const, baseUrl: 'https://example.invalid', model: 'mock' };
  saveAiConfig('demo', cloud);
  installLocalProfile('demo', cfg.baseUrl, cfg.model);
  expect(loadAiConfig('demo')).toEqual(cfg);
  expect(loadAiConfigByProvider('demo', cloud.provider)).toEqual(cloud);
  clearAiConfig('demo');
  saveAiParseMode('demo', 'rule_only');
  installLocalProfile('demo', cfg.baseUrl, cfg.model);
  expect(loadAiConfig('demo')).toBeNull();
  expect(loadAiParseMode('demo')).toBe('rule_only');
});
it('requests direct Qwen4 JSON for entries and prose for questions without thinking', async () => {
  const fetcher = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: { content: '{}' } }) });
  vi.stubGlobal('fetch', fetcher);
  await callOllama(cfg, 'sample', 4096, 60000, undefined, 'entry');
  await callOllama(cfg, 'sample', 4096, 60000);
  const [entry, qa] = fetcher.mock.calls.map(call => JSON.parse(call[1].body));
  expect(entry).toMatchObject({ model: cfg.model, think: false, format: 'json', options: { num_ctx: 4096, num_predict: 384 } });
  expect(qa.think).toBe(false);
  expect(qa.format).toBeUndefined();
});
it('rejects truncated text before it becomes a transaction', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ done_reason: 'length', message: { content: '{}' } }) }));
  await expect(callOllama(cfg, 'sample', 4096, 60000)).rejects.toThrow('truncated');
});
it('does not send an image without a Zhipu key or default a custom endpoint to the cloud', async () => {
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  expect((await parseScreenshot('mock', loadScreenshotConfig('demo'))).error).toContain('API Key');
  expect(fetcher).not.toHaveBeenCalled();
  localStorage.setItem('mcb_demo_ai_shot_config', JSON.stringify({ provider: 'custom_local' }));
  expect(loadScreenshotConfig('demo').baseUrl).toBe('');
});
it('preserves a busy response and never immediately retries it', async () => {
  const fetcher = vi.fn().mockResolvedValue({ ok: false, status: 429, json: async () => ({ error: { code: '1305' } }) });
  vi.stubGlobal('fetch', fetcher);
  expect((await parseScreenshot('mock', vision)).error).toContain('1305');
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it('sends image content to GLM and receives a draft', async () => {
  const content = JSON.stringify({ transactions: [{ type: 'expense', amount: 26.37, raw: '-26.37 CNY' }] });
  const fetcher = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ choices: [{ message: { content } }] }) });
  vi.stubGlobal('fetch', fetcher);
  const result = await parseScreenshot('data:image/jpeg;base64,TEST', vision);
  expect(result.transactions[0].amount).toBe(26.37);
  const [url, options] = fetcher.mock.calls[0];
  expect(url).toBe('https://open.bigmodel.cn/api/paas/v4/chat/completions');
  const data = JSON.parse(options.body);
  expect(data.model).toBe('glm-4.6v-flash');
  expect(data.thinking).toEqual({ type: 'disabled' });
  expect(data.messages[0].content[1].image_url.url).toBe('data:image/jpeg;base64,TEST');
});

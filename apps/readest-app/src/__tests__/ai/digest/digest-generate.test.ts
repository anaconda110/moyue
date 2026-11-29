// @vitest-environment node
import { APICallError } from 'ai';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { DEFAULT_AI_SETTINGS } from '@/services/ai/constants';
import {
  callDigestModel,
  digestFailureReason,
  isDigestContentPolicyError,
} from '@/services/ai/digest/generate';
import {
  DigestContentPolicyError,
  DigestEmptyResponseError,
  DigestParseError,
} from '@/services/ai/digest/types';
import type { AISettings } from '@/services/ai/types';

const { generateTextMock, providerFactoryMock } = vi.hoisted(() => ({
  generateTextMock: vi.fn(),
  providerFactoryMock: vi.fn(),
}));

vi.mock('ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('ai')>()),
  generateText: generateTextMock,
}));

vi.mock('@/services/ai/providers', () => ({
  getAIProvider: providerFactoryMock,
}));

const settings: AISettings = { ...DEFAULT_AI_SETTINGS, enabled: true };

const call = () => callDigestModel({ settings, prompt: 'digest this' });

function apiError(statusCode: number, body: string, message = 'Request failed') {
  return new APICallError({
    message,
    url: 'http://gateway.test/v1/chat/completions',
    requestBodyValues: {},
    statusCode,
    responseBody: body,
    isRetryable: false,
  });
}

const POLICY_BODY = JSON.stringify({
  error: { message: 'Inappropriate input/output rejected for security reasons', code: '18' },
});

beforeEach(() => {
  generateTextMock.mockReset();
  providerFactoryMock.mockReset();
  providerFactoryMock.mockReturnValue({ getModel: () => 'digest-model' });
});

describe('callDigestModel', () => {
  test('retries an empty response instead of failing the first time', async () => {
    generateTextMock
      .mockResolvedValueOnce({ text: '   ' })
      .mockResolvedValueOnce({ text: '{"summary":"ok"}' });

    await expect(call()).resolves.toBe('{"summary":"ok"}');
    expect(generateTextMock).toHaveBeenCalledTimes(2);
  });

  test('gives up with an empty-response error after the retries are spent', async () => {
    generateTextMock.mockResolvedValue({ text: '' });

    await expect(call()).rejects.toBeInstanceOf(DigestEmptyResponseError);
    // AI_RETRY_CONFIGS.CHAT allows three attempts.
    expect(generateTextMock).toHaveBeenCalledTimes(3);
  });

  test('fails a content-policy 400 on the first call without retrying', async () => {
    generateTextMock.mockRejectedValue(apiError(400, POLICY_BODY));

    const error = await call().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(DigestContentPolicyError);
    expect((error as DigestContentPolicyError).reason).toBe('content-policy');
    expect(generateTextMock).toHaveBeenCalledTimes(1);
  });

  test('does not retry other 4xx client errors either', async () => {
    generateTextMock.mockRejectedValue(apiError(422, '{"error":"bad request"}'));

    const error = await call().catch((caught: unknown) => caught);

    expect(error).not.toBeInstanceOf(DigestContentPolicyError);
    expect(digestFailureReason(error)).toBe('transport');
    expect(generateTextMock).toHaveBeenCalledTimes(1);
  });

  test('still retries server errors', async () => {
    generateTextMock
      .mockRejectedValueOnce(apiError(503, '{"error":"unavailable"}'))
      .mockResolvedValueOnce({ text: '{"summary":"recovered"}' });

    await expect(call()).resolves.toBe('{"summary":"recovered"}');
    expect(generateTextMock).toHaveBeenCalledTimes(2);
  });

  test('builds the provider once even when the call is retried', async () => {
    generateTextMock
      .mockRejectedValueOnce(apiError(503, '{"error":"unavailable"}'))
      .mockResolvedValueOnce({ text: '{"summary":"ok"}' });

    await expect(call()).resolves.toBe('{"summary":"ok"}');
    expect(providerFactoryMock).toHaveBeenCalledTimes(1);
  });
});

describe('digestFailureReason', () => {
  test('maps each error onto the stored taxonomy', () => {
    expect(digestFailureReason(new DigestContentPolicyError('blocked'))).toBe('content-policy');
    expect(digestFailureReason(new DigestEmptyResponseError())).toBe('empty-response');
    expect(digestFailureReason(new DigestParseError('no json'))).toBe('parse-error');
    expect(digestFailureReason(new Error('socket hang up'))).toBe('transport');
    expect(digestFailureReason('not an error')).toBe('transport');
  });
});

describe('isDigestContentPolicyError', () => {
  test('recognises the SenseNova refusal body', () => {
    expect(isDigestContentPolicyError(apiError(400, POLICY_BODY))).toBe(true);
    expect(isDigestContentPolicyError(apiError(400, '{"error":"model not found"}'))).toBe(false);
    expect(isDigestContentPolicyError(new Error('plain failure'))).toBe(false);
    expect(isDigestContentPolicyError(null)).toBe(false);
  });
});

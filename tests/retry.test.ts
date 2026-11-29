import { describe, expect, it, vi } from "vitest";
import { backoffDelay, isRetryableStatus, TimeoutError, withRetry, withTimeout } from "@/lib/retry";

const noSleep = () => Promise.resolve();

describe("withRetry", () => {
  it("retries until the call succeeds", async () => {
    const fn = vi.fn().mockRejectedValueOnce(new Error("a")).mockRejectedValueOnce(new Error("b")).mockResolvedValue("ok");
    await expect(withRetry(fn, { retries: 3, sleep: noSleep })).resolves.toBe("ok");
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("gives up after the configured number of retries", async () => {
    const fn = vi.fn().mockRejectedValue(new Error("down"));
    await expect(withRetry(fn, { retries: 2, sleep: noSleep })).rejects.toThrow("down");
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("does not retry errors marked as permanent", async () => {
    const fn = vi.fn().mockRejectedValue(new Error("bad request"));
    await expect(withRetry(fn, { retries: 5, sleep: noSleep, isRetryable: () => false })).rejects.toThrow();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("waits with exponential backoff", async () => {
    const delays: number[] = [];
    const fn = vi.fn().mockRejectedValue(new Error("down"));
    await withRetry(fn, {
      retries: 4,
      baseDelayMs: 100,
      maxDelayMs: 10_000,
      random: () => 1,
      sleep: async (ms) => void delays.push(ms),
    }).catch(() => undefined);
    expect(delays).toEqual([100, 200, 400, 800]);
  });
});

describe("backoffDelay", () => {
  it("is capped at maxDelayMs", () => {
    expect(backoffDelay(10, 100, 2_000, () => 1)).toBe(2_000);
  });
});

describe("withTimeout", () => {
  it("rejects with TimeoutError when the promise is too slow", async () => {
    const slow = new Promise((resolve) => setTimeout(resolve, 200));
    await expect(withTimeout(slow, 10, "slow call")).rejects.toBeInstanceOf(TimeoutError);
  });
  it("resolves when the promise is fast enough", async () => {
    await expect(withTimeout(Promise.resolve(5), 100, "fast")).resolves.toBe(5);
  });
});

describe("isRetryableStatus", () => {
  it("retries rate limits and server errors but not client errors", () => {
    expect([429, 500, 503, 529, 408].every(isRetryableStatus)).toBe(true);
    expect([400, 401, 403, 404, 422].some(isRetryableStatus)).toBe(false);
  });
});

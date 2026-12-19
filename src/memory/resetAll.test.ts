import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as settings from '@/api/settings';
import * as context from '@/st/context';
import type { STContext, STMessage } from '@/st/context';
import { getLeaf, resetAllSummaries } from './apply';
import { derivedMeta, memory, recomputeDerived, recomputeDerivedIfStale } from './store';
import { createEmptyMemory, type StoredDelta } from './types';

let seq = 0;
const leafMsg = (delta: StoredDelta, hidden = false): STMessage => ({
  name: 'Elin', is_user: false, is_system: hidden, mes: 'Một đoạn truyện.',
  extra: { bbs_leaf: { id: `reset-${++seq}`, text: 'tóm tắt', delta, createdAt: seq, swipe: 0, v: 1 }, ...(hidden ? { bbs_hidden: true } : {}) },
});
function useChat(chat: STMessage[]) {
  const ctx = { chat, chatMetadata: {}, name1: 'Lâm', name2: 'Elin',
    saveChat: vi.fn().mockResolvedValue(undefined), saveMetadataDebounced: vi.fn(),
    saveMetadata: vi.fn().mockResolvedValue(undefined), reloadCurrentChat: vi.fn().mockResolvedValue(undefined),
    getCurrentChatId: () => 'reset-test',
  } as unknown as STContext;
  vi.spyOn(context, 'getContext').mockReturnValue(ctx);
  recomputeDerived();
  return ctx;
}
const originalVector = settings.apiSettings.vector.enabled;
beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(memory, createEmptyMemory());
  settings.apiSettings.vector.enabled = false;
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  settings.apiSettings.vector.enabled = originalVector;
});

describe('resetAllSummaries', () => {
  it('removes every leaf and generated summary but keeps imported history', () => {
    const ctx = useChat([
      leafMsg({ items: [{ name: 'Kiếm gỗ', op: 'add', quantity: 1 }] } as unknown as StoredDelta, true),
      leafMsg({}, true),
      leafMsg({}),
    ]);
    memory.summaries.push(
      { id: 's1', level: 1, text: 'tổng kết', childIds: [ctx.chat[0].extra!.bbs_leaf!.id, ctx.chat[1].extra!.bbs_leaf!.id] } as never,
      { id: 'imp', level: 1, text: 'lịch sử nhập', childIds: [], imported: true } as never,
    );
    expect(derivedMeta.leaves.length).toBe(3);

    const result = resetAllSummaries();
    expect(result).toEqual({ leaves: 3, summaries: 1 });
    expect(ctx.chat.every(m => !getLeaf(m))).toBe(true);
    expect(memory.summaries.map(s => s.id)).toEqual(['imp']);
    expect(memory.items.length).toBe(0);
    expect(derivedMeta.leaves.length).toBe(0);
    // 已删叶子的 AI 楼重新回到待摘列表
    expect(derivedMeta.pendingFloors.length).toBeGreaterThan(0);
  });
});

describe('recomputeDerivedIfStale', () => {
  it('skips the replay when nothing changed and reruns after a chat change', () => {
    const ctx = useChat([leafMsg({}), leafMsg({})]);
    const rev = derivedMeta.rev;
    recomputeDerivedIfStale();
    expect(derivedMeta.rev).toBe(rev);

    ctx.chat.push({ name: 'Elin', is_user: false, is_system: false, mes: 'Tầng mới.' } as STMessage);
    recomputeDerivedIfStale();
    expect(derivedMeta.rev).toBe(rev + 1);

    delete (ctx.chat[0].extra as Record<string, unknown>).bbs_leaf;
    recomputeDerivedIfStale();
    expect(derivedMeta.rev).toBe(rev + 2);
  });
});

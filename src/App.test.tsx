import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import App from './App';
import { MemoryRepository, resetRepositoryForTests, setRepositoryForTests } from './storage';

describe('Scrub UI', () => {
  beforeEach(() => {
    localStorage.clear();
    resetRepositoryForTests();
  });

  it('does not strand a first-time user in an empty Today and reaches Morning', async () => {
    render(<App />);
    expect(await screen.findByText('抱えた仕事を、毎日選び直す。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'はじめる' }));
    fireEvent.change(screen.getByPlaceholderText('設計メモを見直す'), { target: { value: 'レビューを書く' } });
    fireEvent.click(screen.getByRole('button', { name: '次へ' }));
    expect(screen.getByText('数分でできる小さな一手を1つ。毎日できなくても大丈夫です。')).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('方向 — 例: 技術文章を書く'), { target: { value: '文章を書く' } });
    fireEvent.change(screen.getByPlaceholderText('小さな一手 — 題材を3行メモする'), { target: { value: '題材を3行メモする' } });
    fireEvent.click(screen.getByRole('button', { name: 'Morning Scrub へ' }));
    expect(await screen.findByText('レビューを書く')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: '1' });
    expect(await screen.findByText('Scrub complete')).toBeInTheDocument();
  });

  it('keeps focus in Parking after capture', async () => {
    const repo = new MemoryRepository();
    await repo.setSetting('onboarding_complete', 'true');
    await repo.completeSession(new Date().toLocaleDateString('sv-SE'), 'morning');
    setRepositoryForTests(repo);
    render(<App />);
    fireEvent.click((await screen.findAllByRole('button', { name: /Parking/ }))[0]);
    const input = screen.getByPlaceholderText('今はやらない。でも忘れたくないこと…');
    await waitFor(() => expect(input).toHaveFocus());
    fireEvent.change(input, { target: { value: 'あとで調べる' } });
    fireEvent.submit(input.closest('form')!);
    await screen.findByText('あとで調べる');
    await waitFor(() => expect(input).toHaveFocus());
  });

  it('shows a retryable error instead of a blank screen when storage fails', async () => {
    const repo = new MemoryRepository();
    repo.listTasks = async () => { throw new Error('database unavailable'); };
    setRepositoryForTests(repo);
    render(<App />);
    expect(await screen.findByText('Scrub を開けませんでした')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'もう一度試す' })).toBeInTheDocument();
  });
});

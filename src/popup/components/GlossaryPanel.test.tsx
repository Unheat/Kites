import { afterEach, describe, it, expect, vi } from 'vitest';

vi.hoisted(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
});

vi.mock('../../shared/utils/download', () => ({
  triggerBrowserDownload: vi.fn(),
}));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import GlossaryPanel from './GlossaryPanel';
import { MAX_GLOSSARY_ENTRIES, MAX_GLOSSARY_TERM_LENGTH } from '../../shared/glossary';
import { triggerBrowserDownload } from '../../shared/utils/download';

const downloadMock = vi.mocked(triggerBrowserDownload);
const roots: ReturnType<typeof createRoot>[] = [];
afterEach(async () => {
  await act(async () => { roots.splice(0).forEach((root) => root.unmount()); });
  document.body.replaceChildren();
  downloadMock.mockClear();
});

const setFieldValue = (field: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
};

const setSelectValue = (select: HTMLSelectElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
  setter?.call(select, value);
  select.dispatchEvent(new Event('change', { bubbles: true }));
};

const importFile = async (input: HTMLInputElement, file: File) => {
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

describe('GlossaryPanel', () => {
  it('renders glossary toggle and list of entries', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const updateState = vi.fn();
    const onClose = vi.fn();

    await act(async () => {
      root.render(
        <GlossaryPanel
          glossaryEnabled={true}
          glossaryEntries={[{ source: '先輩', target: 'Senpai' }]}
          updateState={updateState}
          onClose={onClose}
        />
      );
    });

    expect(container.textContent).toContain('Translation Glossary');
    expect(container.textContent).toContain('先輩');
    expect(container.textContent).toContain('Senpai');
    expect(container.textContent).toContain('Google Translate does not support glossary');
    expect(container.textContent).toContain('Do not add sensitive data');

    // Toggle switch test
    const switchBtn = container.querySelector('button[role="switch"]') as HTMLButtonElement;
    expect(switchBtn.getAttribute('data-state')).toBe('checked');

    await act(async () => {
      switchBtn.click();
    });
    expect(updateState).toHaveBeenCalledWith({ glossaryEnabled: false });

    // Close button test
    const closeBtn = container.querySelector('button[aria-label="Close translation glossary"]') as HTMLButtonElement;
    await act(async () => {
      closeBtn.click();
    });
    expect(onClose).toHaveBeenCalled();
  });

  it('adds a new valid entry on button click', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const updateState = vi.fn();

    await act(async () => {
      root.render(
        <GlossaryPanel
          glossaryEnabled={false}
          glossaryEntries={[]}
          updateState={updateState}
          onClose={vi.fn()}
        />
      );
    });

    const inputs = container.querySelectorAll('input[type="text"]');
    const sourceInput = inputs[0] as HTMLInputElement;
    const targetInput = inputs[1] as HTMLInputElement;
    const addBtn = container.querySelector('button[title="Add glossary entry"]') as HTMLButtonElement;

    expect(addBtn.disabled).toBe(true);

    const setInputValue = (input: HTMLInputElement, value: string) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };

    await act(async () => {
      setInputValue(sourceInput, '先生');
      setInputValue(targetInput, 'Sensei');
    });

    expect(addBtn.disabled).toBe(false);

    await act(async () => {
      addBtn.click();
    });

    expect(updateState).toHaveBeenCalledWith({
      glossaryEntries: [{ source: '先生', target: 'Sensei' }],
    });
  });

  it('enforces entry capacity and input limits with accessible controls', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const updateState = vi.fn();
    await act(async () => {
      root.render(<GlossaryPanel glossaryEnabled={true} glossaryEntries={Array.from({ length: MAX_GLOSSARY_ENTRIES }, (_, i) => ({ source: `Name${i}`, target: `Target${i}` }))} updateState={updateState} onClose={vi.fn()} />);
    });
    expect(container.querySelector<HTMLInputElement>('input[aria-label="Source"]')?.maxLength).toBe(MAX_GLOSSARY_TERM_LENGTH);
    expect(container.querySelector<HTMLInputElement>('input[aria-label="Preferred"]')?.maxLength).toBe(MAX_GLOSSARY_TERM_LENGTH);
    const add = container.querySelector<HTMLButtonElement>(`button[title="Maximum ${MAX_GLOSSARY_ENTRIES} entries reached"]`)!;
    expect(add.disabled).toBe(true);
    await act(async () => add.click());
    expect(updateState).not.toHaveBeenCalled();
  });

  it('removes an entry when trash button clicked', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const updateState = vi.fn();

    await act(async () => {
      root.render(
        <GlossaryPanel
          glossaryEnabled={true}
          glossaryEntries={[
            { source: 'A', target: '1' },
            { source: 'B', target: '2' },
          ]}
          updateState={updateState}
          onClose={vi.fn()}
        />
      );
    });

    const trashButtons = container.querySelectorAll('button[title="Remove entry"]');
    expect(trashButtons.length).toBe(2);

    await act(async () => {
      (trashButtons[0] as HTMLButtonElement).click();
    });

    expect(updateState).toHaveBeenCalledWith({
      glossaryEntries: [{ source: 'B', target: '2' }],
    });
  });

  it('renders richer fields and edits an existing entry', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const updateState = vi.fn();
    const entry = {
      source: '先輩',
      target: 'Senpai',
      category: 'character',
      gender: 'male',
      aliases: ['せんぱい'],
      description: 'Upperclassman',
      origin: 'ai' as const,
    };

    await act(async () => {
      root.render(
        <GlossaryPanel
          glossaryEnabled={true}
          glossaryEntries={[entry]}
          updateState={updateState}
          onClose={vi.fn()}
        />
      );
    });

    expect(container.textContent).toContain('character');
    expect(container.textContent).toContain('male');
    expect(container.textContent).toContain('せんぱい');
    expect(container.textContent).toContain('Upperclassman');
    expect(container.textContent).toContain('AI');

    const editBtn = container.querySelector<HTMLButtonElement>('button[title="Edit entry"]')!;
    await act(async () => { editBtn.click(); });

    expect(container.querySelector<HTMLInputElement>('input[aria-label="Source"]')?.value).toBe('先輩');
    expect(container.querySelector<HTMLInputElement>('input[aria-label="Preferred"]')?.value).toBe('Senpai');
    expect(container.querySelector<HTMLInputElement>('input[aria-label="Category"]')?.value).toBe('character');
    expect(container.querySelector<HTMLInputElement>('input[aria-label="Gender"]')?.value).toBe('male');
    expect(container.querySelector<HTMLInputElement>('input[aria-label="Aliases"]')?.value).toBe('せんぱい');
    expect(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Description"]')?.value).toBe('Upperclassman');
    expect(container.querySelector<HTMLSelectElement>('select[aria-label="Origin"]')?.value).toBe('ai');

    const targetInput = container.querySelector<HTMLInputElement>('input[aria-label="Preferred"]')!;
    const descriptionInput = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Description"]')!;
    await act(async () => {
      setFieldValue(targetInput, 'Senpai-san');
      setFieldValue(descriptionInput, 'Respected upperclassman');
    });

    const saveBtn = container.querySelector<HTMLButtonElement>('button[title="Save entry"]')!;
    await act(async () => { saveBtn.click(); });

    expect(updateState).toHaveBeenCalledWith({
      glossaryEntries: [{
        source: '先輩',
        target: 'Senpai-san',
        category: 'character',
        gender: 'male',
        aliases: ['せんぱい'],
        description: 'Respected upperclassman',
        origin: 'ai',
      }],
    });
  });

  it('adds an entry with optional fields from the details section', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const updateState = vi.fn();

    await act(async () => {
      root.render(
        <GlossaryPanel
          glossaryEnabled={true}
          glossaryEntries={[]}
          updateState={updateState}
          onClose={vi.fn()}
        />
      );
    });

    const detailsToggle = container.querySelector<HTMLButtonElement>('button[aria-label="Toggle optional fields"]')!;
    await act(async () => { detailsToggle.click(); });

    await act(async () => {
      setFieldValue(container.querySelector<HTMLInputElement>('input[aria-label="Source"]')!, '先生');
      setFieldValue(container.querySelector<HTMLInputElement>('input[aria-label="Preferred"]')!, 'Sensei');
      setFieldValue(container.querySelector<HTMLInputElement>('input[aria-label="Category"]')!, 'character');
      setFieldValue(container.querySelector<HTMLInputElement>('input[aria-label="Gender"]')!, 'male');
      setFieldValue(container.querySelector<HTMLInputElement>('input[aria-label="Aliases"]')!, 'せんぱい, Senpai');
      setFieldValue(container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Description"]')!, 'Teacher');
      setSelectValue(container.querySelector<HTMLSelectElement>('select[aria-label="Origin"]')!, 'user');
    });

    const addBtn = container.querySelector<HTMLButtonElement>('button[title="Add glossary entry"]')!;
    await act(async () => { addBtn.click(); });

    expect(updateState).toHaveBeenCalledWith({
      glossaryEntries: [{
        source: '先生',
        target: 'Sensei',
        category: 'character',
        gender: 'male',
        aliases: ['せんぱい', 'Senpai'],
        description: 'Teacher',
        origin: 'user',
      }],
    });
  });

  it('reports duplicate source terms instead of overwriting', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const updateState = vi.fn();

    await act(async () => {
      root.render(
        <GlossaryPanel
          glossaryEnabled={true}
          glossaryEntries={[{ source: 'A', target: '1' }]}
          updateState={updateState}
          onClose={vi.fn()}
        />
      );
    });

    await act(async () => {
      setFieldValue(container.querySelector<HTMLInputElement>('input[aria-label="Source"]')!, 'A');
      setFieldValue(container.querySelector<HTMLInputElement>('input[aria-label="Preferred"]')!, '2');
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[title="Add glossary entry"]')!.click();
    });

    expect(updateState).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('already exists');
  });

  it('imports a JSON glossary file, merges with existing entries and reports duplicates', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const updateState = vi.fn();

    await act(async () => {
      root.render(
        <GlossaryPanel
          glossaryEnabled={true}
          glossaryEntries={[{ source: 'A', target: '1' }]}
          updateState={updateState}
          onClose={vi.fn()}
        />
      );
    });

    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(['\uFEFF' + JSON.stringify([
      { source: 'B', target: '2', category: 'item' },
      { source: 'A', target: 'duplicate' },
    ])], 'glossary.json', { type: 'application/json' });
    await importFile(fileInput, file);

    expect(updateState).toHaveBeenCalledWith({
      glossaryEntries: [
        { source: 'A', target: '1' },
        { source: 'B', target: '2', category: 'item' },
      ],
    });
    const status = container.querySelector('[role="status"]');
    expect(status?.textContent).toContain('Imported 1 entry');
    expect(status?.textContent).toContain('1 duplicate skipped');
  });

  it('replaces existing entries when import mode is replace', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const updateState = vi.fn();

    await act(async () => {
      root.render(
        <GlossaryPanel
          glossaryEnabled={true}
          glossaryEntries={[{ source: 'A', target: '1' }]}
          updateState={updateState}
          onClose={vi.fn()}
        />
      );
    });

    await act(async () => {
      setSelectValue(container.querySelector<HTMLSelectElement>('select[aria-label="Import mode"]')!, 'replace');
    });
    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    await importFile(fileInput, new File([JSON.stringify([{ source: 'B', target: '2' }])], 'glossary.json', { type: 'application/json' }));

    expect(updateState).toHaveBeenCalledWith({
      glossaryEntries: [{ source: 'B', target: '2' }],
    });
    expect(container.querySelector('[role="status"]')?.textContent).toContain('Replaced glossary with 1 entry');
  });

  it.each([
    {
      caseName: 'invalid JSON',
      fileName: 'broken.json',
      content: '{bad',
      expected: 'broken.json: not valid JSON.',
    },
    {
      caseName: 'a non-array JSON document',
      fileName: 'broken.json',
      content: '{"a":1}',
      expected: 'broken.json: expected a JSON array of glossary entries.',
    },
    {
      caseName: 'a non-object JSON entry',
      fileName: 'broken.json',
      content: '[1]',
      expected: 'broken.json: entry 1 must be an object.',
    },
    {
      caseName: 'an invalid JSON entry field',
      fileName: 'broken.json',
      content: '[{"source":1,"target":"x"}]',
      expected: 'broken.json: entry 1 has a field with an invalid value.',
    },
    {
      caseName: 'an empty JSON entry field',
      fileName: 'broken.json',
      content: '[{"source":" ","target":"x"}]',
      expected: 'broken.json: entry 1 is missing a source or target.',
    },
    {
      caseName: 'a TSV line with the wrong field count',
      fileName: 'broken.tsv',
      content: 'only-one-field',
      expected: 'broken.tsv: line 1: expected 2 or 3 tab-separated fields.',
    },
    {
      caseName: 'a TSV line with an empty field',
      fileName: 'broken.tsv',
      content: '\tTarget',
      expected: 'broken.tsv: line 1 is missing a source or target.',
    },
    {
      caseName: 'a TXT line without a separator',
      fileName: 'broken.txt',
      content: 'no arrow here',
      expected: 'broken.txt: line 1: expected "source->translation" or tab-separated fields.',
    },
  ])('localizes $caseName without changing entries', async ({ fileName, content, expected }) => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const updateState = vi.fn();

    await act(async () => {
      root.render(
        <GlossaryPanel
          glossaryEnabled={true}
          glossaryEntries={[{ source: 'A', target: '1' }]}
          updateState={updateState}
          onClose={vi.fn()}
        />
      );
    });

    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    await importFile(fileInput, new File([content], fileName, { type: 'application/json' }));

    expect(updateState).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(expected);
  });

  it('rejects unsupported import file types', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const updateState = vi.fn();

    await act(async () => {
      root.render(
        <GlossaryPanel
          glossaryEnabled={true}
          glossaryEntries={[]}
          updateState={updateState}
          onClose={vi.fn()}
        />
      );
    });

    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    await importFile(fileInput, new File(['a,b'], 'glossary.csv', { type: 'text/csv' }));

    expect(updateState).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Unsupported');
  });

  it.each([
    ['json', 'kites-glossary.json', 'application/json'],
    ['tsv', 'kites-glossary.tsv', 'text/tab-separated-values'],
    ['txt', 'kites-glossary.txt', 'text/plain'],
  ] as const)('exports glossary as %s', async (format, filename, mime) => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);

    await act(async () => {
      root.render(
        <GlossaryPanel
          glossaryEnabled={true}
          glossaryEntries={[{ source: '先輩', target: 'Senpai', description: 'Upperclassman' }]}
          updateState={vi.fn()}
          onClose={vi.fn()}
        />
      );
    });

    await act(async () => {
      setSelectValue(container.querySelector<HTMLSelectElement>('select[aria-label="Export format"]')!, format);
    });
    const exportBtn = container.querySelector<HTMLButtonElement>('button[title="Export glossary"]')!;
    await act(async () => { exportBtn.click(); });

    expect(downloadMock).toHaveBeenCalledTimes(1);
    const [blob, name] = downloadMock.mock.calls[0] as [Blob, string];
    expect(name).toBe(filename);
    expect(blob.type).toContain(mime);
    const text = await blob.text();
    if (format === 'json') {
      expect(JSON.parse(text)).toEqual([{ source: '先輩', target: 'Senpai', description: 'Upperclassman' }]);
    } else if (format === 'tsv') {
      expect(text).toBe('先輩\tSenpai\tUpperclassman\n');
    } else {
      expect(text).toBe('先輩->Senpai # Upperclassman\n');
    }
  });

  it('keeps Add disabled for whitespace-only input and trims values before saving', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const updateState = vi.fn();

    await act(async () => {
      root.render(
        <GlossaryPanel
          glossaryEnabled={true}
          glossaryEntries={[]}
          updateState={updateState}
          onClose={vi.fn()}
        />
      );
    });

    const sourceInput = container.querySelector<HTMLInputElement>('input[aria-label="Source"]')!;
    const targetInput = container.querySelector<HTMLInputElement>('input[aria-label="Preferred"]')!;
    const addBtn = container.querySelector<HTMLButtonElement>('button[title="Add glossary entry"]')!;

    await act(async () => {
      setFieldValue(sourceInput, '   ');
      setFieldValue(targetInput, '   ');
    });
    expect(addBtn.disabled).toBe(true);

    await act(async () => {
      setFieldValue(sourceInput, '  先生  ');
      setFieldValue(targetInput, '  Sensei  ');
    });
    expect(addBtn.disabled).toBe(false);

    await act(async () => {
      addBtn.click();
    });

    expect(updateState).toHaveBeenCalledWith({
      glossaryEntries: [{ source: '先生', target: 'Sensei' }],
    });
    expect(sourceInput.value).toBe('');
    expect(targetInput.value).toBe('');
  });

  it('enables the glossary when the toggle is clicked while disabled', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const updateState = vi.fn();

    await act(async () => {
      root.render(
        <GlossaryPanel
          glossaryEnabled={false}
          glossaryEntries={[]}
          updateState={updateState}
          onClose={vi.fn()}
        />
      );
    });

    const switchBtn = container.querySelector<HTMLButtonElement>('button[role="switch"]')!;
    expect(switchBtn.getAttribute('data-state')).toBe('unchecked');

    await act(async () => {
      switchBtn.click();
    });
    expect(updateState).toHaveBeenCalledWith({ glossaryEnabled: true });
  });

  it('removes the normalized entry when stored rows include invalid entries', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    roots.push(root);
    const updateState = vi.fn();

    await act(async () => {
      root.render(
        <GlossaryPanel
          glossaryEnabled={true}
          glossaryEntries={[
            { source: '', target: 'invalid' },
            { source: 'A', target: '1' },
            { source: 'B', target: '2' },
          ]}
          updateState={updateState}
          onClose={vi.fn()}
        />
      );
    });

    const trashButtons = container.querySelectorAll<HTMLButtonElement>('button[title="Remove entry"]');
    expect(trashButtons.length).toBe(2);

    await act(async () => {
      trashButtons[0].click();
    });

    expect(updateState).toHaveBeenCalledWith({
      glossaryEntries: [{ source: 'B', target: '2' }],
    });
  });
});

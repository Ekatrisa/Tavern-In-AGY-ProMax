import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type LocalFileImportKind = 'chat' | 'lorebook' | 'card' | 'preset';

function filterSpecForKind(kind: LocalFileImportKind): {
  title: string;
  winFilter: string;
  extensions: string[];
} {
  switch (kind) {
    case 'chat':
      return {
        title: 'Select SillyTavern Chat History (.jsonl)',
        winFilter: 'SillyTavern Chat (*.jsonl)|*.jsonl|Text / NDJSON (*.txt;*.ndjson)|*.txt;*.ndjson|All Files (*.*)|*.*',
        extensions: ['jsonl', 'txt', 'ndjson'],
      };
    case 'lorebook':
      return {
        title: 'Select World Info / Lorebook JSON File(s)',
        winFilter: 'World Info JSON (*.json)|*.json|All Files (*.*)|*.*',
        extensions: ['json'],
      };
    case 'card':
      return {
        title: 'Select Character Card (.png or .json)',
        winFilter: 'Character Cards (*.png;*.json)|*.png;*.json|PNG Cards (*.png)|*.png|JSON Cards (*.json)|*.json|All Files (*.*)|*.*',
        extensions: ['png', 'json'],
      };
    case 'preset':
      return {
        title: 'Select Chat Completion Preset (.json)',
        winFilter: 'Preset JSON (*.json)|*.json|All Files (*.*)|*.*',
        extensions: ['json'],
      };
  }
}

/**
 * Opens the native OS file picker dialog (Windows PowerShell STA `OpenFileDialog`,
 * macOS `osascript`, or Linux `zenity`) and returns the chosen local file path(s).
 * Returns an empty array if the user cancels the dialog.
 */
export async function pickLocalFilesFromDisk(
  kind: LocalFileImportKind,
  opts: { multiSelect?: boolean } = {},
): Promise<string[]> {
  const spec = filterSpecForKind(kind);
  const multi = Boolean(opts.multiSelect);

  if (process.platform === 'win32') {
    const safeTitle = spec.title.replace(/'/g, "''");
    const safeFilter = spec.winFilter.replace(/'/g, "''");
    const psScript = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      'Add-Type -AssemblyName System.Windows.Forms',
      '$owner = New-Object System.Windows.Forms.Form',
      '$owner.TopMost = $true',
      '$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen',
      '$owner.Opacity = 0',
      '$owner.ShowInTaskbar = $false',
      '$dlg = New-Object System.Windows.Forms.OpenFileDialog',
      `$dlg.Title = '${safeTitle}'`,
      `$dlg.Filter = '${safeFilter}'`,
      `$dlg.Multiselect = ${multi ? '$true' : '$false'}`,
      '$dlg.RestoreDirectory = $true',
      '$res = $dlg.ShowDialog($owner)',
      '$owner.Dispose()',
      'if ($res -eq [System.Windows.Forms.DialogResult]::OK) {',
      '  foreach ($f in $dlg.FileNames) { Write-Output $f }',
      '}',
    ].join('; ');

    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-Command', psScript],
      {
        encoding: 'utf8',
        windowsHide: false,
        timeout: 300_000,
        maxBuffer: 4 * 1024 * 1024,
      },
    );
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  }

  if (process.platform === 'darwin') {
    const extList = spec.extensions.map((e) => `"${e}"`).join(', ');
    const script = multi
      ? `set chosen to choose file with prompt "${spec.title}" of type {${extList}} with multiple selections allowed\nset out to ""\nrepeat with f in chosen\nset out to out & POSIX path of f & linefeed\nend repeat\nreturn out`
      : `POSIX path of (choose file with prompt "${spec.title}" of type {${extList}})`;
    try {
      const { stdout } = await execFileAsync('osascript', ['-e', script], {
        encoding: 'utf8',
        timeout: 300_000,
      });
      return stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  // Linux fallback via zenity
  try {
    const args = ['--file-selection', `--title=${spec.title}`];
    if (multi) args.push('--multiple', '--separator=\n');
    const { stdout } = await execFileAsync('zenity', args, {
      encoding: 'utf8',
      timeout: 300_000,
    });
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

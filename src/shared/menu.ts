export const FILE_MENU_COMMANDS = [
  'save',
  'save-as',
  'open-project',
  'import-media',
  'import-transcript',
  'import-project',
  'export-project'
] as const;

export type FileMenuCommand = typeof FILE_MENU_COMMANDS[number];

export const APPLICATION_MENU_SECTIONS = ['File', 'Edit', 'View', 'Window', 'Help'] as const;

export type ApplicationMenuSection = typeof APPLICATION_MENU_SECTIONS[number];

export interface WindowBootstrap {
  projectPath: string | null;
  archivePath: string | null;
  segmentId?: string | null;
}

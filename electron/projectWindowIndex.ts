/** Tracks the one native window that owns each open project. */
export class ProjectWindowIndex {
  private readonly byProject = new Map<string, number>();

  get(projectPath: string): number | undefined {
    return this.byProject.get(projectPath);
  }

  register(projectPath: string, windowId: number): void {
    const existing = this.byProject.get(projectPath);
    if (existing !== undefined && existing !== windowId) throw new Error('Project already has an open window.');
    this.byProject.set(projectPath, windowId);
  }

  release(projectPath: string, windowId: number): void {
    if (this.byProject.get(projectPath) === windowId) this.byProject.delete(projectPath);
  }
}

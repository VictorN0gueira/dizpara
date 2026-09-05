export interface Command {
  execute: () => void
  revert: () => void
}

export function createBulkCommand(commands: Command[]): Command {
  return {
    execute: () => {
      for (const c of commands) c.execute()
    },
    revert: () => {
      for (let i = commands.length - 1; i >= 0; i--) commands[i].revert()
    },
  }
}

const HISTORY_LIMIT = 50

export class HistoryManager {
  private undoStack: Command[] = []
  private redoStack: Command[] = []

  runCommand(command: Command, options?: { skipExecute?: boolean }): void {
    if (!options?.skipExecute) command.execute()
    this.undoStack.push(command)
    if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift()
    this.redoStack = []
  }

  runBulkCommand(commands: Command[], options?: { skipExecute?: boolean }): void {
    if (commands.length === 0) return
    this.runCommand(createBulkCommand(commands), options)
  }

  undo(): void {
    const command = this.undoStack.pop()
    if (!command) return
    command.revert()
    this.redoStack.push(command)
  }

  redo(): void {
    const command = this.redoStack.pop()
    if (!command) return
    command.execute()
    this.undoStack.push(command)
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0
  }
}

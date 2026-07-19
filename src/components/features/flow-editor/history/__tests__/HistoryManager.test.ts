import { describe, it, expect } from 'vitest'
import { HistoryManager, createBulkCommand, type Command } from '../HistoryManager'

function fakeCommand(): { command: Command; log: string[] } {
  const log: string[] = []
  const command: Command = {
    execute: () => log.push('execute'),
    revert: () => log.push('revert'),
  }
  return { command, log }
}

describe('HistoryManager — runCommand/undo/redo', () => {
  it('runCommand executa o comando imediatamente', () => {
    const history = new HistoryManager()
    const { command, log } = fakeCommand()
    history.runCommand(command)
    expect(log).toEqual(['execute'])
  })

  it('undo chama revert do último comando rodado', () => {
    const history = new HistoryManager()
    const { command, log } = fakeCommand()
    history.runCommand(command)
    history.undo()
    expect(log).toEqual(['execute', 'revert'])
  })

  it('redo chama execute novamente após um undo', () => {
    const history = new HistoryManager()
    const { command, log } = fakeCommand()
    history.runCommand(command)
    history.undo()
    history.redo()
    expect(log).toEqual(['execute', 'revert', 'execute'])
  })

  it('undo sem nada no histórico não faz nada (sem erro)', () => {
    const history = new HistoryManager()
    expect(() => history.undo()).not.toThrow()
  })

  it('redo sem nada para refazer não faz nada (sem erro)', () => {
    const history = new HistoryManager()
    expect(() => history.redo()).not.toThrow()
  })

  it('rodar um novo comando limpa a pilha de redo', () => {
    const history = new HistoryManager()
    const a = fakeCommand()
    const b = fakeCommand()
    history.runCommand(a.command)
    history.undo()
    history.runCommand(b.command)
    history.redo() // não deve refazer 'a', pois a pilha de redo foi limpa
    expect(a.log).toEqual(['execute', 'revert'])
  })

  it('undo/redo múltiplos respeitam a ordem LIFO', () => {
    const history = new HistoryManager()
    const a = fakeCommand()
    const b = fakeCommand()
    history.runCommand(a.command)
    history.runCommand(b.command)
    history.undo() // desfaz b
    history.undo() // desfaz a
    expect(a.log).toEqual(['execute', 'revert'])
    expect(b.log).toEqual(['execute', 'revert'])
  })

  it('canUndo/canRedo refletem o estado das pilhas', () => {
    const history = new HistoryManager()
    expect(history.canUndo).toBe(false)
    expect(history.canRedo).toBe(false)
    const { command } = fakeCommand()
    history.runCommand(command)
    expect(history.canUndo).toBe(true)
    expect(history.canRedo).toBe(false)
    history.undo()
    expect(history.canUndo).toBe(false)
    expect(history.canRedo).toBe(true)
  })

  it('runCommand com skipExecute não chama execute mas empilha para undo', () => {
    const history = new HistoryManager()
    const { command, log } = fakeCommand()
    history.runCommand(command, { skipExecute: true })
    expect(log).toEqual([])
    history.undo()
    expect(log).toEqual(['revert'])
  })

  it('respeita o limite de histórico (mais antigo cai fora)', () => {
    const history = new HistoryManager()
    const commands = Array.from({ length: 51 }, () => fakeCommand())
    for (const { command } of commands) history.runCommand(command)
    // desfaz os 50 mais recentes possíveis
    for (let i = 0; i < 50; i++) history.undo()
    // o comando mais antigo (índice 0) não deveria ter sido desfeito — saiu do histórico
    expect(commands[0].log).toEqual(['execute'])
    // o comando no índice 1 (agora o mais antigo dentro do limite) deve ter sido desfeito
    expect(commands[1].log).toEqual(['execute', 'revert'])
    expect(history.canUndo).toBe(false)
  })
})

describe('createBulkCommand', () => {
  it('execute roda todos os comandos em ordem', () => {
    const order: string[] = []
    const commands: Command[] = [
      { execute: () => order.push('a'), revert: () => {} },
      { execute: () => order.push('b'), revert: () => {} },
    ]
    createBulkCommand(commands).execute()
    expect(order).toEqual(['a', 'b'])
  })

  it('revert roda todos os comandos em ordem REVERSA', () => {
    const order: string[] = []
    const commands: Command[] = [
      { execute: () => {}, revert: () => order.push('a') },
      { execute: () => {}, revert: () => order.push('b') },
    ]
    createBulkCommand(commands).revert()
    expect(order).toEqual(['b', 'a'])
  })

  it('funciona através do HistoryManager como um único passo de undo', () => {
    const history = new HistoryManager()
    const order: string[] = []
    history.runBulkCommand([
      { execute: () => order.push('exec-a'), revert: () => order.push('revert-a') },
      { execute: () => order.push('exec-b'), revert: () => order.push('revert-b') },
    ])
    expect(order).toEqual(['exec-a', 'exec-b'])
    history.undo()
    expect(order).toEqual(['exec-a', 'exec-b', 'revert-b', 'revert-a'])
    expect(history.canUndo).toBe(false)
  })

  it('runBulkCommand com array vazio não faz nada', () => {
    const history = new HistoryManager()
    history.runBulkCommand([])
    expect(history.canUndo).toBe(false)
  })
})

// GameParams pickle reader. Protocol 2 is the current client format.
const EMPTY_TUPLE = Object.freeze([])

function decode(data) {
  if (!data || !data.length) throw new Error('empty pickle stream')
  const reader = new Reader(data)
  return reader.parse()
}

class Reader {
  constructor(data) {
    this.data = data
    this.pos = 0
    this.stack = []
    this.marks = []
    this.memo = []
  }

  parse() {
    const { data } = this
    while (this.pos < data.length) {
      const op = data[this.pos++]
      switch (op) {
        case 0x80: this.readU8(); break
        case 0x95: this.pos += 8; break
        case 0x2e: return this.stack.length ? this.pop() : null
        case 0x28: this.marks.push(this.stack.length); break
        case 0x30: this.pop(); break
        case 0x31: {
          const mark = this.markPop()
          this.stack.length = mark
          break
        }
        case 0x32: this.stack.push(this.peek()); break
        case 0x29: this.stack.push(EMPTY_TUPLE); break
        case 0x5d: this.stack.push([]); break
        case 0x7d: this.stack.push(new Map()); break
        case 0x8f: this.stack.push(new Set()); break
        case 0x6c: {
          const mark = this.markPop()
          this.stack.push(this.stack.splice(mark))
          break
        }
        case 0x64: {
          const mark = this.markPop()
          const items = this.stack.splice(mark)
          if (items.length & 1) throw new Error('DICT odd item count')
          const dict = new Map()
          for (let i = 0; i < items.length; i += 2) dict.set(items[i], items[i + 1])
          this.stack.push(dict)
          break
        }
        case 0x74: this.stack.push(this.tupleFromMark()); break
        case 0x85: this.stack.push([this.pop()]); break
        case 0x86: {
          const b = this.pop()
          const a = this.pop()
          this.stack.push([a, b])
          break
        }
        case 0x87: {
          const c = this.pop()
          const b = this.pop()
          const a = this.pop()
          this.stack.push([a, b, c])
          break
        }
        case 0x61: {
          const value = this.pop()
          this.asList(this.peek()).push(value)
          break
        }
        case 0x65: {
          const mark = this.markPop()
          this.asList(this.stack[mark - 1]).push(...this.stack.splice(mark))
          break
        }
        case 0x90: {
          const mark = this.markPop()
          const set = this.asSet(this.stack[mark - 1])
          for (const item of this.stack.splice(mark)) set.add(item)
          break
        }
        case 0x73: {
          const value = this.pop()
          const key = this.pop()
          this.asMap(this.peek()).set(key, value)
          break
        }
        case 0x75: {
          const mark = this.markPop()
          const dict = this.asMap(this.stack[mark - 1])
          const items = this.stack.splice(mark)
          if (items.length & 1) throw new Error('SETITEMS odd item count')
          for (let i = 0; i < items.length; i += 2) dict.set(items[i], items[i + 1])
          break
        }
        case 0x4e: this.stack.push(null); break
        case 0x88: this.stack.push(true); break
        case 0x89: this.stack.push(false); break
        case 0x4b: this.stack.push(this.readU8()); break
        case 0x4d: this.stack.push(this.readU8() | (this.readU8() << 8)); break
        case 0x4a: this.stack.push(this.readInt32LE()); break
        case 0x49: this.stack.push(parseLongText(this.readLine())); break
        case 0x4c: {
          let text = this.readLine()
          if (text.endsWith('L') || text.endsWith('l')) text = text.slice(0, -1)
          this.stack.push(parseLongText(text))
          break
        }
        case 0x47: {
          this.ensure(8)
          this.stack.push(this.data.readDoubleBE(this.pos))
          this.pos += 8
          break
        }
        case 0x46: this.stack.push(Number(this.readLine())); break
        case 0x8a: this.stack.push(this.readLong(this.readU8())); break
        case 0x8b: {
          const len = this.readInt32LE()
          if (len < 0 || len > 1000000) throw new Error('LONG4 invalid length')
          this.stack.push(this.readLong(len))
          break
        }
        case 0x54: this.stack.push(this.readPy2String(this.readInt32LE())); break
        case 0x55: this.stack.push(this.readPy2String(this.readU8())); break
        case 0x58: this.stack.push(this.readUtf8(this.readInt32LE())); break
        case 0x56: this.stack.push(this.readLine()); break
        case 0x53: this.stack.push(this.readQuotedString()); break
        case 0x42: this.stack.push(this.readBytes(this.readInt32LE())); break
        case 0x43: this.stack.push(this.readBytes(this.readU8())); break
        case 0x8c: this.stack.push(this.readUtf8(this.readU8())); break
        case 0x8d: this.stack.push(this.readUtf8(this.checkedLen(this.readUInt64LE()))); break
        case 0x8e:
        case 0x96: this.stack.push(this.readBytes(this.checkedLen(this.readUInt64LE()))); break
        case 0x68: this.stack.push(this.memoGet(this.readU8())); break
        case 0x71: this.memoSet(this.readU8(), this.peek()); break
        case 0x6a: this.stack.push(this.memoGet(this.readUInt32LE())); break
        case 0x72: this.memoSet(this.readUInt32LE(), this.peek()); break
        case 0x67: this.stack.push(this.memoGet(Number(this.readLine()))); break
        case 0x70: this.memoSet(Number(this.readLine()), this.peek()); break
        case 0x94: this.memoSet(this.memo.length, this.peek()); break
        case 0x63: this.stack.push(resolveGlobal(this.readLine(), this.readLine())); break
        case 0x93: {
          const name = this.pop()
          const module = this.pop()
          this.stack.push(resolveGlobal(String(module), String(name)))
          break
        }
        case 0x6f: {
          const mark = this.markPop()
          const items = this.stack.splice(mark)
          if (!items.length) throw new Error('OBJ without class')
          this.stack.push(instantiate(items[0], items.slice(1)))
          break
        }
        case 0x69: {
          const module = this.readLine()
          const name = this.readLine()
          const mark = this.markPop()
          this.stack.push(instantiate(resolveGlobal(module, name), this.stack.splice(mark)))
          break
        }
        case 0x81: {
          const args = this.pop()
          const cls = this.pop()
          this.stack.push(instantiate(cls, asArgs(args)))
          break
        }
        case 0x92: {
          this.pop()
          const args = this.pop()
          const cls = this.pop()
          this.stack.push(instantiate(cls, asArgs(args)))
          break
        }
        case 0x52: {
          const args = this.pop()
          const func = this.pop()
          this.stack.push(reduce(func, asArgs(args)))
          break
        }
        case 0x62: {
          const state = this.pop()
          const target = this.peek()
          if (!target || !target.__gp) {
            if (state == null) break
            throw new Error('BUILD target is not RawObject')
          }
          if (state == null) break
          if (state instanceof Map) mergeState(target, state)
          else if (Array.isArray(state)) applyStateTuple(target, state)
          else throw new Error('unsupported BUILD state')
          break
        }
        default: throw new Error('unsupported pickle opcode ' + op)
      }
    }
    throw new Error('pickle stream ended without STOP')
  }

  pop() {
    if (!this.stack.length) throw new Error('stack underflow')
    return this.stack.pop()
  }

  peek() {
    if (!this.stack.length) throw new Error('stack is empty')
    return this.stack[this.stack.length - 1]
  }

  markPop() {
    if (!this.marks.length) throw new Error('MARK missing')
    return this.marks.pop()
  }

  tupleFromMark() {
    return this.stack.splice(this.markPop())
  }

  asList(value) {
    if (Array.isArray(value)) return value
    throw new Error('expected list')
  }

  asSet(value) {
    if (value instanceof Set) return value
    throw new Error('expected set')
  }

  asMap(value) {
    if (value instanceof Map) return value
    throw new Error('expected dict')
  }

  memoGet(index) {
    if (index < 0 || index >= this.memo.length || this.memo[index] === undefined) {
      throw new Error('memo miss ' + index)
    }
    return this.memo[index]
  }

  memoSet(index, value) {
    this.memo[index] = value
  }

  ensure(size) {
    if (size < 0 || this.pos + size > this.data.length) throw new Error('truncated pickle stream')
  }

  readU8() {
    this.ensure(1)
    return this.data[this.pos++]
  }

  readInt32LE() {
    this.ensure(4)
    const value = this.data.readInt32LE(this.pos)
    this.pos += 4
    return value
  }

  readUInt32LE() {
    this.ensure(4)
    const value = this.data.readUInt32LE(this.pos)
    this.pos += 4
    return value
  }

  readUInt64LE() {
    this.ensure(8)
    const value = this.data.readBigUInt64LE(this.pos)
    this.pos += 8
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('integer too large')
    return Number(value)
  }

  readLine() {
    const start = this.pos
    while (this.pos < this.data.length && this.data[this.pos] !== 0x0a) this.pos++
    if (this.pos >= this.data.length) throw new Error('unterminated line')
    const text = this.data.toString('latin1', start, this.pos)
    this.pos++
    return text
  }

  checkedLen(len) {
    if (len < 0 || this.pos + len > this.data.length) throw new Error('invalid length ' + len)
    return len
  }

  readPy2String(len) {
    const size = this.checkedLen(len)
    const text = decodeBytes(this.data, this.pos, size)
    this.pos += size
    return text
  }

  readUtf8(len) {
    const size = this.checkedLen(len)
    const text = this.data.toString('utf8', this.pos, this.pos + size)
    this.pos += size
    return text
  }

  readBytes(len) {
    const size = this.checkedLen(len)
    const bytes = this.data.subarray(this.pos, this.pos + size)
    this.pos += size
    return bytes
  }

  readLong(len) {
    const size = this.checkedLen(len)
    if (!size) return 0
    let value = 0n
    for (let i = 0; i < size; i++) value |= BigInt(this.data[this.pos + i]) << BigInt(8 * i)
    if (this.data[this.pos + size - 1] & 0x80) value -= 1n << BigInt(8 * size)
    this.pos += size
    if (value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(value)
    return value
  }

  readQuotedString() {
    const quote = this.readU8()
    const bytes = []
    while (this.pos < this.data.length) {
      const value = this.data[this.pos++]
      if (value === quote) {
        if (this.pos < this.data.length && this.data[this.pos] === 0x0a) this.pos++
        return decodeBytes(Buffer.from(bytes), 0, bytes.length)
      }
      if (value !== 0x5c) {
        bytes.push(value)
        continue
      }
      if (this.pos >= this.data.length) break
      const escape = this.data[this.pos++]
      switch (escape) {
        case 0x6e: bytes.push(0x0a); break
        case 0x72: bytes.push(0x0d); break
        case 0x74: bytes.push(0x09); break
        case 0x5c: bytes.push(0x5c); break
        case 0x27: bytes.push(0x27); break
        case 0x22: bytes.push(0x22); break
        case 0x78: {
          this.ensure(2)
          bytes.push(parseInt(this.data.toString('latin1', this.pos, this.pos + 2), 16))
          this.pos += 2
          break
        }
        default: bytes.push(escape)
      }
    }
    throw new Error('unterminated STRING literal')
  }
}

function resolveGlobal(module, name) {
  const full = module + '.' + name
  switch (full) {
    case 'GameParams.GPData': return { __class: 'GPData' }
    case 'GameParams.TypeInfo': return { __class: 'TypeInfo' }
    case 'copy_reg._reconstructor':
    case 'copyreg._reconstructor': return { __func: '_reconstructor' }
    case '__builtin__.object':
    case 'builtins.object': return { __class: 'object' }
    default: throw new Error('unsupported GLOBAL: ' + full)
  }
}

function instantiate(cls, args) {
  if (!cls || !cls.__class) throw new Error('unsupported callable')
  const obj = { __gp: cls.__class, fields: new Map() }
  if (args.length === 1 && args[0] instanceof Map) mergeState(obj, args[0])
  return obj
}

function reduce(func, args) {
  if (func && func.__func === '_reconstructor') {
    if (args.length < 3) throw new Error('_reconstructor needs 3 args')
    const obj = instantiate(args[0], [])
    if (args[2] instanceof Map) mergeState(obj, args[2])
    else if (Array.isArray(args[2])) applyStateTuple(obj, args[2])
    return obj
  }
  if (func && func.__class) return instantiate(func, args)
  throw new Error('unsupported REDUCE callable')
}

function mergeState(obj, state) {
  for (const [key, value] of state) {
    if (typeof key !== 'string') throw new Error('BUILD state key is not str')
    obj.fields.set(key, value)
  }
}

function applyStateTuple(obj, tuple) {
  if (tuple.length !== 2) throw new Error('unsupported BUILD tuple state')
  if (tuple[0] instanceof Map) mergeState(obj, tuple[0])
  if (tuple[1] instanceof Map) mergeState(obj, tuple[1])
}

function asArgs(value) {
  if (Array.isArray(value)) return value
  throw new Error('expected args tuple')
}

function parseLongText(text) {
  const value = BigInt(text)
  if (value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(value)
  return value
}

function decodeBytes(data, offset, length) {
  let ascii = true
  for (let i = offset; i < offset + length; i++) {
    if (data[i] > 0x7f) {
      ascii = false
      break
    }
  }
  if (ascii) return data.toString('latin1', offset, offset + length)
  const slice = data.subarray(offset, offset + length)
  const utf8 = slice.toString('utf8')
  return Buffer.from(utf8, 'utf8').equals(slice) ? utf8 : slice.toString('latin1')
}

module.exports = { decode }

/**
 * agentPythonExport.ts — 把 Agent 预设导出成可独立运行的 Python 单文件。
 *
 * 定位：便携子集，不是 AI-KM 的克隆。只导出 OpenAI-compatible 对话循环 +
 * 文件 / 搜索 / Shell / Python 这几个不依赖平台的能力；MCP、知识库、插件、
 * 子智能体和审批不会导出，生成文件里会明确列出。
 */

export const PORTABLE_AGENT_TOOLS = [
  'read_file',
  'write_file',
  'list_dir',
  'search_files',
  'replace_in_file',
  'shell',
  'run_code',
  'working_directory',
] as const

export type PortableAgentTool = (typeof PORTABLE_AGENT_TOOLS)[number]

export interface AgentPythonExportInput {
  id?: string
  name: string
  systemPrompt: string
  tools: string[]
  maxSteps?: number
  model?: string
  baseUrl?: string
}

export interface AgentPythonExportResult {
  code: string
  exportedTools: string[]
  unsupportedTools: string[]
}

const TOOL_SPECS: Record<PortableAgentTool, any> = {
  read_file: {
    name: 'read_file',
    description: 'Read a UTF-8 text file inside the workspace.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path relative to the workspace, or an absolute path inside it.' },
        offset: { type: 'integer', description: 'Optional 1-based line offset.' },
        limit: { type: 'integer', description: 'Optional maximum number of lines.' },
      },
      required: ['path'],
    },
  },
  write_file: {
    name: 'write_file',
    description: 'Create or overwrite a UTF-8 text file inside the workspace.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        content: { type: 'string' },
      },
      required: ['path', 'content'],
    },
  },
  list_dir: {
    name: 'list_dir',
    description: 'List files and directories under a workspace directory.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Directory path; defaults to the workspace root.' } },
    },
  },
  search_files: {
    name: 'search_files',
    description: 'Search text inside workspace files (simple substring/regex scan).',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        path: { type: 'string', description: 'Directory to search; defaults to workspace root.' },
        regex: { type: 'boolean' },
        limit: { type: 'integer' },
      },
      required: ['query'],
    },
  },
  replace_in_file: {
    name: 'replace_in_file',
    description: 'Replace an exact text fragment in one workspace file.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        old: { type: 'string' },
        new: { type: 'string' },
        count: { type: 'integer', description: 'Maximum replacements; defaults to 1.' },
      },
      required: ['path', 'old', 'new'],
    },
  },
  shell: {
    name: 'shell',
    description: 'Run a shell command inside the workspace with a timeout.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        timeout: { type: 'integer', description: 'Timeout seconds; defaults to 120.' },
      },
      required: ['command'],
    },
  },
  run_code: {
    name: 'run_code',
    description: 'Run a Python snippet inside the workspace with a timeout.',
    parameters: {
      type: 'object',
      properties: {
        code: { type: 'string' },
        timeout: { type: 'integer' },
      },
      required: ['code'],
    },
  },
  working_directory: {
    name: 'working_directory',
    description: 'Return the absolute workspace path.',
    parameters: { type: 'object', properties: {} },
  },
}

function utf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let bin = ''
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i])
  return btoa(bin)
}

function pyString(value: string): string {
  return JSON.stringify(String(value ?? ''))
}

/** 生成单文件 Python Agent；只使用 Python 标准库，不需要安装依赖。 */
export function buildAgentPythonFile(input: AgentPythonExportInput): AgentPythonExportResult {
  const selected = Array.from(new Set(input.tools || []))
  const exported = selected.filter((n): n is PortableAgentTool => (PORTABLE_AGENT_TOOLS as readonly string[]).includes(n))
  const unsupported = selected.filter((n) => !(PORTABLE_AGENT_TOOLS as readonly string[]).includes(n))
  const specs = exported.map((n) => TOOL_SPECS[n])
  const preset = {
    name: input.name || 'agent',
    maxSteps: Math.max(1, Math.min(100, Number(input.maxSteps) || 24)),
    model: input.model || 'deepseek-chat',
    baseUrl: input.baseUrl || 'https://api.openai.com/v1',
    systemPrompt: input.systemPrompt || '',
    tools: exported,
  }
  const presetB64 = utf8Base64(JSON.stringify(preset))
  const specsB64 = utf8Base64(JSON.stringify(specs))
  const title = pyString(preset.name)

  return {
    code: PY_TEMPLATE
      .replace('__PRESET_B64__', presetB64)
      .replace('__SPECS_B64__', specsB64)
      .replace('__TITLE__', title),
    exportedTools: exported,
    unsupportedTools: unsupported,
  }
}

const PY_TEMPLATE = String.raw`#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Portable Agent: __TITLE__
Generated by AI-KM.

This file runs without AI-KM. It is a portable subset:
  supported   : read_file, write_file, list_dir, search_files, replace_in_file, shell, run_code
  NOT included: MCP, knowledge base, plugins, subagents, approvals, AI-KM UI

Setup:
  export AIKM_API_KEY="..."
  python this_file.py --task "your task" --workspace ./project

The generated file only uses the Python standard library.
"""

import argparse
import base64
import json
import os
import re
import subprocess
from pathlib import Path
import sys
import tempfile
import urllib.request

PRESET = json.loads(base64.b64decode("__PRESET_B64__").decode("utf-8"))
TOOL_SPECS = json.loads(base64.b64decode("__SPECS_B64__").decode("utf-8"))
WORKSPACE = os.path.abspath(os.getcwd())
MAX_OUTPUT = 200_000


def _inside_workspace(path: str) -> str:
    p = Path(path)
    if not p.is_absolute():
        p = Path(WORKSPACE) / p
    p = p.resolve()
    root = Path(WORKSPACE).resolve()
    try:
        if os.path.commonpath([str(p), str(root)]) != str(root):
            raise ValueError("path is outside the workspace")
    except ValueError:
        raise ValueError("path is outside the workspace")
    return str(p)


def _read_text(path: str, offset: int = 0, limit: int = 0) -> str:
    p = _inside_workspace(path)
    with open(p, "r", encoding="utf-8", errors="replace") as f:
        lines = f.readlines()
    start = max(0, int(offset or 0) - 1)
    selected = lines[start:start + int(limit)] if int(limit or 0) > 0 else lines[start:]
    text = "".join(selected)
    return text[:MAX_OUTPUT]


def _write_text(path: str, content: str) -> str:
    p = _inside_workspace(path)
    os.makedirs(os.path.dirname(p) or ".", exist_ok=True)
    with open(p, "w", encoding="utf-8") as f:
        f.write(content)
    return "written: " + p


def _list_dir(path: str = ".") -> str:
    p = _inside_workspace(path or ".")
    rows = []
    for name in sorted(os.listdir(p)):
        full = os.path.join(p, name)
        rows.append(("[D] " if os.path.isdir(full) else "[F] ") + name)
    return "\n".join(rows) or "(empty)"


def _search(query: str, path: str = ".", regex: bool = False, limit: int = 200) -> str:
    root = _inside_workspace(path or ".")
    try:
        pattern = re.compile(query) if regex else None
    except re.error as e:
        return "invalid regex: " + str(e)
    hits = []
    for base, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d not in (".git", "node_modules", "__pycache__", ".venv", "venv")]
        for name in files:
            full = os.path.join(base, name)
            try:
                with open(full, "r", encoding="utf-8", errors="ignore") as f:
                    for lineno, line in enumerate(f, 1):
                        ok = bool(pattern.search(line)) if pattern else (query in line)
                        if ok:
                            rel = os.path.relpath(full, WORKSPACE)
                            hits.append(f"{rel}:{lineno}: {line.rstrip()[:300]}")
                            if len(hits) >= int(limit or 200):
                                return "\n".join(hits)
            except (OSError, UnicodeError):
                continue
    return "\n".join(hits) or "no matches"


def _replace(path: str, old: str, new: str, count: int = 1) -> str:
    p = _inside_workspace(path)
    with open(p, "r", encoding="utf-8") as f:
        text = f.read()
    n = max(1, int(count or 1))
    if old not in text:
        return "text not found"
    text = text.replace(old, new, n)
    with open(p, "w", encoding="utf-8") as f:
        f.write(text)
    return "replaced"


def _shell(command: str, timeout: int = 120) -> str:
    try:
        proc = subprocess.run(
            command,
            shell=True,
            cwd=WORKSPACE,
            text=True,
            encoding="utf-8",
            errors="replace",
            capture_output=True,
            timeout=max(1, int(timeout or 120)),
        )
    except subprocess.TimeoutExpired:
        return "command timed out"
    out = (proc.stdout or "") + (proc.stderr or "")
    return out[:MAX_OUTPUT] or f"(exit {proc.returncode})"


def _run_code(code: str, timeout: int = 120) -> str:
    fd, path = tempfile.mkstemp(prefix="agent_", suffix=".py", dir=WORKSPACE)
    os.close(fd)
    try:
        with open(path, "w", encoding="utf-8") as f:
            f.write(code)
        return _shell(f'"{sys.executable}" "{path}"', timeout)
    finally:
        try:
            os.remove(path)
        except OSError:
            pass


def run_tool(name: str, args: dict) -> str:
    try:
        if name == "read_file":
            return _read_text(args.get("path", ""), args.get("offset", 0), args.get("limit", 0))
        if name == "write_file":
            return _write_text(args.get("path", ""), args.get("content", ""))
        if name == "list_dir":
            return _list_dir(args.get("path", "."))
        if name == "search_files":
            return _search(args.get("query", ""), args.get("path", "."), bool(args.get("regex")), args.get("limit", 200))
        if name == "replace_in_file":
            return _replace(args.get("path", ""), args.get("old", ""), args.get("new", ""), args.get("count", 1))
        if name == "shell":
            return _shell(args.get("command", ""), args.get("timeout", 120))
        if name == "run_code":
            return _run_code(args.get("code", ""), args.get("timeout", 120))
        if name == "working_directory":
            return WORKSPACE
        return "unsupported tool: " + name
    except Exception as e:
        return "tool error: " + str(e)


def call_model(messages: list, api_key: str, base_url: str, model: str) -> dict:
    payload = {
        "model": model,
        "messages": messages,
        "temperature": 0.2,
    }
    if TOOL_SPECS:
        payload["tools"] = TOOL_SPECS
        payload["tool_choice"] = "auto"
    req = urllib.request.Request(
        base_url.rstrip("/") + "/chat/completions",
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": "Bearer " + api_key,
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=180) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    return data["choices"][0]["message"]


def run_agent(task: str, api_key: str, base_url: str, model: str, max_steps: int, verbose: bool = False) -> str:
    messages = [
        {"role": "system", "content": PRESET.get("systemPrompt", "")},
        {"role": "user", "content": task},
    ]
    for step in range(max_steps):
        msg = call_model(messages, api_key, base_url, model)
        tool_calls = msg.get("tool_calls") or []
        messages.append({
            "role": "assistant",
            "content": msg.get("content") or "",
            **({"tool_calls": tool_calls} if tool_calls else {}),
        })
        if not tool_calls:
            return msg.get("content") or ""
        for call in tool_calls:
            fn = call.get("function") or {}
            name = fn.get("name") or ""
            try:
                args = json.loads(fn.get("arguments") or "{}")
            except json.JSONDecodeError:
                args = {}
            result = run_tool(name, args)
            if verbose:
                print(f"[step {step + 1}] {name}: {result[:200]}", file=sys.stderr)
            messages.append({
                "role": "tool",
                "tool_call_id": call.get("id", ""),
                "content": result,
            })
    return "stopped after max steps"


def main() -> int:
    parser = argparse.ArgumentParser(description="Portable AI-KM agent")
    parser.add_argument("--task", help="task instruction; omit to read stdin")
    parser.add_argument("--workspace", default=".", help="workspace directory")
    parser.add_argument("--model", default=os.getenv("AIKM_MODEL") or PRESET.get("model"))
    parser.add_argument("--base-url", default=os.getenv("AIKM_BASE_URL") or PRESET.get("baseUrl"))
    parser.add_argument("--api-key", default=os.getenv("AIKM_API_KEY") or "")
    parser.add_argument("--max-steps", type=int, default=int(PRESET.get("maxSteps") or 24))
    parser.add_argument("--verbose", action="store_true")
    args = parser.parse_args()

    global WORKSPACE
    WORKSPACE = os.path.abspath(args.workspace)
    task = args.task if args.task else sys.stdin.read().strip()
    if not task:
        parser.error("no task: pass --task or pipe text on stdin")
    if not args.api_key:
        parser.error("missing API key: set AIKM_API_KEY or pass --api-key")

    try:
        answer = run_agent(task, args.api_key, args.base_url, args.model, max(1, args.max_steps), args.verbose)
        print(answer)
        return 0
    except Exception as e:
        print("agent failed: " + str(e), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
`

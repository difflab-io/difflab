# Install Default Flows

1. Run `difflab setup` to see whether `autoreview.md` and `autoaddress.md` are missing or already installed under `$DIFFLAB_HOME/flows/`.
2. Explain what each bundled flow does:
   - `autoreview`: runs `difflab-review new` and optional `/pr` draft and review actions without folding in address steps.
   - `autoaddress`: runs `difflab-review address` and optional CI checks plus `pr publish` without merging.
3. Ask the user to confirm installation (and whether to pass `--force` if existing files differ).
4. Run `difflab setup --install --flows` (add `--force` only when approved).
5. Run `difflab setup` again to verify both default flows report `[ok]`.

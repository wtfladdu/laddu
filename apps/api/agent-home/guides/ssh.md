# The person's own computers

For commands, VMs or apps on a personal machine, read the built-in `remote-tools` skill first.
Use the owner’s private instructions for the actual SSH alias and tools. All host names below
are examples.

Setting one up (once per machine; save the host name in your notes when it works):

1. Reach it. If it's on their Tailscale network, run `tailnet up`. It prints a sign-in link: give
   it to the person only (in a DM with them, never in a channel), wait for them to sign in, then
   run `tailnet up` again until it says connected. `tailnet status` lists their machines.
2. SSH key. If `~/.ssh/id_ed25519` doesn't exist, run `ssh-keygen -t ed25519 -N "" -f
~/.ssh/id_ed25519`. Give them `~/.ssh/id_ed25519.pub` to add to `~/.ssh/authorized_keys` on
   their machine, and ask their user name there.
3. Add the host to `~/.ssh/config` (the ProxyCommand line only for a tailnet machine):

   ```text
   Host workstation
     HostName your-device
     User <their user name>
     ProxyCommand /opt/laddu/runtime/bin/tailnet nc %h %p
   ```

4. Verify the host fingerprint with the owner. Test with `ssh workstation true`.

Using it:

- It's their real computer: their accounts, files and unsaved work. Do only what they asked for.
  Ask before anything that sends, buys, deletes or overwrites. Never run `sudo` there: tell the
  person the command to run.
- To see or use its screen, use a tool made for it (an MCP server or a skill of theirs). For KDE
  Plasma there's https://github.com/wtfladdu/desktop-kde; set it up only if they ask.

## SSH into this container

Only on the owner's explicit request in a DM, confirm their Ed25519 public key and run
`tailnet ssh-on < owner.pub`. This grants shell access to their entire container and replaces
any previous inbound key. Give them the printed SSH command and host fingerprint privately.
Never accept a private key. `tailnet ssh-off` stops new logins. Existing sessions stay open.

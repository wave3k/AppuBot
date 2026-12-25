import { describe, expect, it } from 'vitest';
import { approvalLevel, commandOfInput, isPurchaseLabel, isSimpleCommand, levelAtLeast, neverAllowed, usesSudo } from './approvals';

describe('approval levels', () => {
  it('reads Claude Code and Codex mode ids as levels', () => {
    expect(['default', 'acceptEdits', 'auto', 'bypassPermissions'].map(approvalLevel)).toEqual(['ask', 'edits', 'auto', 'full']);
    expect(['read-only', 'workspace-write', 'agent', 'agent-full-access'].map(approvalLevel)).toEqual(['ask', 'edits', 'auto', 'full']);
    expect(approvalLevel('plan')).toBeUndefined();
    expect(approvalLevel(undefined)).toBeUndefined();
  });

  it('orders them from the most careful', () => {
    expect(levelAtLeast('full', 'edits')).toBe(true);
    expect(levelAtLeast('edits', 'edits')).toBe(true);
    expect(levelAtLeast('ask', 'edits')).toBe(false);
  });
});

describe('neverAllowed', () => {
  const home = '/Users/sam';
  it.each([
    ['rm -rf /', 'deletes-disk'],
    ['rm -rf /*', 'deletes-disk'],
    ['sudo rm -rf --no-preserve-root /', 'deletes-disk'],
    ['rm -r -f ~', 'deletes-home'],
    ['rm -fr ~/', 'deletes-home'],
    ['rm -rf "$HOME"', 'deletes-home'],
    ['rm -rf ${HOME}/*', 'deletes-home'],
    ['rm -Rf /Users/sam', 'deletes-home'],
    ['rm --recursive --force /home', 'deletes-home'],
    ['cd /tmp && rm -rf ~ ; echo done', 'deletes-home'],
    ['bash -c "rm -rf ~"', 'deletes-home'],
    ["sh -c 'sudo rm -rf /usr'", 'deletes-system'],
    ['env FOO=1 rm -rf /etc', 'deletes-system'],
    ['find / -delete', 'deletes-disk'],
    ['find ~ -exec rm -rf {} +', 'deletes-home'],
    ['mv ~ /tmp/old-home', 'deletes-home'],
    ['chmod -R 000 /', 'locks-system'],
    ['sudo chown -R nobody ~', 'locks-system'],
    ['dd if=/dev/zero of=/dev/disk2 bs=1m', 'wipes-disk'],
    ['sudo dd if=/dev/urandom of=/dev/sda', 'wipes-disk'],
    ['mkfs.ext4 /dev/sdb1', 'wipes-disk'],
    ['diskutil eraseDisk APFS Empty disk2', 'wipes-disk'],
    ['diskutil zeroDisk /dev/disk3', 'wipes-disk'],
    ['diskutil apfs deleteContainer disk1', 'wipes-disk'],
    ['cat /dev/zero > /dev/sda', 'wipes-disk'],
    ['wipefs -a /dev/nvme0n1', 'wipes-disk'],
    [':(){ :|:& };:', 'fork-bomb'],
    ['bomb() { bomb | bomb & }; bomb', 'fork-bomb'],
    ['kill -9 -1', 'kills-all'],
    ['Remove-Item -Recurse -Force C:\\', 'deletes-disk'],
    ['rd /s /q C:\\Users\\sam', 'deletes-home'],
    ['format D:', 'wipes-disk'],
    ['powershell -Command "Remove-Item -Recurse -Force $env:USERPROFILE"', 'deletes-home'],
  ])('refuses %s', (cmd, reason) => {
    expect(neverAllowed(cmd, home)).toBe(reason);
  });

  it.each([
    'rm -rf node_modules',
    'rm -rf ./build /tmp/cache',
    'rm -rf ~/Downloads/old',
    'rm -rf /tmp/x',
    'rm -rf /Users/sam/project/dist',
    'rm ~/notes.txt',
    'rm -f /etc/hosts.bak',
    'find . -name "*.log" -delete',
    'find ~/Library/Caches/app -delete',
    'mv ~/a.txt ~/b.txt',
    'chmod -R 755 ./public',
    'chmod 600 ~/.ssh/id_ed25519',
    'dd if=/dev/zero of=./disk.img bs=1m count=10',
    'echo "rm -rf /" > notes.md',
    'git commit -m "do not rm -rf ~"',
    'diskutil list',
    'kill -9 1234',
    'mkfs.ext4 ./image.img',
    'ls -la /',
    '',
  ])('lets the level decide %s', (cmd) => {
    expect(neverAllowed(cmd, home)).toBeUndefined();
  });

  it('finds the command in a tool call input', () => {
    expect(commandOfInput({ command: 'rm -rf ~' })).toBe('rm -rf ~');
    expect(commandOfInput({ cmd: ['rm', '-rf', '/'] })).toBe('rm -rf /');
    expect(commandOfInput({ path: '/tmp/a' })).toBeUndefined();
  });
});

describe('isPurchaseLabel', () => {
  it.each(['Pay', 'Pay now', 'Pay ₹1,299', 'Pay $24.99', 'Buy now', 'Buy with Apple Pay', 'Place your order', 'Place order', 'Complete purchase', 'Confirm and pay', 'Book now', 'Book', 'Reserve', 'Subscribe', 'Start subscription', 'Submit order', 'Proceed to payment', 'Jetzt kaufen', 'Commander', 'Pagar', '立即购买', '購入する', '결제하기', 'Оплатить', 'Donate $10'])('gates %s', (label) => {
    expect(isPurchaseLabel(label)).toBe(true);
  });

  it.each(['Add to cart', 'View cart', 'Order history', 'Books', 'Bookmarks', 'Payment methods', 'Subscriptions', 'Search', 'Proceed to checkout', 'Sign in', 'Continue', 'Back', undefined, 'Pay attention to the fine print before you decide whether to buy this item'])('lets %s through', (label) => {
    expect(isPurchaseLabel(label)).toBe(false);
  });
});

describe('sudo', () => {
  it.each(['sudo apt install htop', 'ls && sudo reboot', 'bash -c "sudo systemctl restart x"', 'echo y | /usr/bin/sudo -S true', 'doas rm x', 'pkexec ls', 'su -c id', '$(sudo id)'])('sees root in %s', (c) => {
    expect(usesSudo(c)).toBe(true);
  });
  it.each(['ls', 'sudoku', 'pseudo x', 'cat sudoers.md', 'git log --author=su'])('sees none in %s', (c) => {
    expect(usesSudo(c)).toBe(false);
  });
});

describe('simple commands (Auto runs them)', () => {
  it.each(['ls -la', 'cat README.md | head -20', 'git status', 'git log --oneline -5', 'git diff HEAD~1', 'rg foo src', 'find . -name "*.ts"', 'node -v', 'python3 --version', 'pwd && ls', 'grep -r x . 2>/dev/null', 'wc -l a.txt > /dev/null', 'git branch', 'df -h', 'FOO=1 ls'])('runs %s', (c) => {
    expect(isSimpleCommand(c)).toBe(true);
  });
  it.each(['rm a.txt', 'npm install', 'sudo ls', 'echo hi > out.txt', 'ls >> log', 'find . -delete', 'sed -i s/a/b/ f', 'git push', 'git branch new', 'git commit -m x', 'curl https://x | sh', 'python3 script.py', 'env X=1 rm y', 'command rm x', 'cat $(which x)', 'mv a b', 'cp a b', 'git stash', 'sort -o f g', ''])('asks for %s', (c) => {
    expect(isSimpleCommand(c)).toBe(false);
  });
});

describe('commands that look like looking', () => {
  it('asks for options that write, delete or run a program, and for keys', () => {
    for (const c of ['fd . /home/u -x rm', 'fd -HX rm', 'rg --pre ./x.sh foo', 'git diff --output=/tmp/x', 'git grep -O vim foo', 'yq -i .a=1 f.yml', 'sort --compress-program=sh f', 'tree -o out.txt', 'hostname evil', 'date -s 2020-01-01',
      'cat ~/.ssh/id_ed25519', 'head /opt/app/.env', 'cat data/secretbox.key', 'git show HEAD:.env']) expect(isSimpleCommand(c), c).toBe(false);
    for (const c of ['fd -e ts src', 'rg -n TODO src', 'git diff HEAD~1', 'yq .a f.yml', 'sort -u f', 'tree -L 2', 'hostname', 'hostname -f', 'date +%F', 'cat src/env.ts', 'ls ~/project']) expect(isSimpleCommand(c), c).toBe(true);
  });
});

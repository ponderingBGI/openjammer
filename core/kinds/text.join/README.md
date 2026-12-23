# text.join

Puts two texts together: `a`, then `between`, then `b`.

- `between` is one space unless you set it. It is left out when `a` or `b` is empty.
- A text is written in double quotes. Inside the quotes, write `\"` for a quote, `\\` for a backslash and `\n` for a new line.

```
node hello text.join a="good" b="evening"
node say   ctl.print
wire hello.text -> say.text
```

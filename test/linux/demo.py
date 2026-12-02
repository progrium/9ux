"""A small file to edit in vim, inside 9/UX's Run Command."""


def fib(n):
    a, b = 0, 1
    for _ in range(n):
        a, b = b, a + b
    return a


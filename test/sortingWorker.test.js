'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const messages = [];
globalThis.self = {
    postMessage: (message) => messages.push(message)
};

const sortingWorkerReady = import('../my-app/src/workers/pythonSort.worker.js');

const validateCode = async (code) => {
    await sortingWorkerReady;
    messages.length = 0;
    await globalThis.self.onmessage({ data: { mode: 'validate', code } });
    return [...messages];
};

const bubbleSortCode = `
def sort_steps(values):
    for i in range(len(values) - 1):
        for j in range(len(values) - i - 1):
            if values[j] > values[j + 1]:
                values[j], values[j + 1] = values[j + 1], values[j]
                yield values.copy()
    yield values.copy()
`;

test('sorting worker accepts sort_steps when all supplied arrays are sorted', async () => {
    const output = await validateCode(bubbleSortCode);

    assert.deepEqual(output, [{ type: 'validated', cases: 3 }]);
});

test('sorting worker rejects missing functions, imports and unchanged output', async () => {
    const missingFunction = await validateCode('def bubble_sort(values):\n    yield values.copy()');
    assert.equal(missingFunction[0].type, 'error');
    assert.match(missingFunction[0].message, /Добавьте функцию sort_steps\(values\)/);

    const importAttempt = await validateCode('import time\ndef sort_steps(values):\n    yield values.copy()');
    assert.equal(importAttempt[0].type, 'error');
    assert.match(importAttempt[0].message, /Импорты в алгоритме не поддерживаются/);

    const unchangedArray = await validateCode('def sort_steps(values):\n    yield values.copy()');
    assert.equal(unchangedArray[0].type, 'error');
    assert.equal(unchangedArray[0].message, 'Алгоритм завершился без сортировки массива');
});

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export class MemoryBank {
	constructor() {
		this.memory = Object.create(null);
	}

	rememberPlace(name, x, y, z) {
		if (typeof name !== 'string' || !name || UNSAFE_KEYS.has(name)) return;
		this.memory[name] = [x, y, z];
	}

	recallPlace(name) {
		if (typeof name !== 'string' || UNSAFE_KEYS.has(name) || !Object.hasOwn(this.memory, name)) return undefined;
		return this.memory[name];
	}

	getJson() {
		return { ...this.memory };
	}

	loadJson(json) {
		this.memory = Object.create(null);
		if (!json || typeof json !== 'object' || Array.isArray(json)) return;
		for (const [name, place] of Object.entries(json)) {
			if (UNSAFE_KEYS.has(name) || !Array.isArray(place)) continue;
			this.memory[name] = place;
		}
	}

	getKeys() {
		return Object.keys(this.memory).join(', ')
	}
}
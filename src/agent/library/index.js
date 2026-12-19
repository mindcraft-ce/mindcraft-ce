import * as skills from './skills.js';
import * as world from './world.js';


// A function is a skill when its body holds a doc block opened with /** and closed with **/. Helpers keep their
// notes in // comments, and a block closed the ordinary way, with */, is not taken: it would be read up to the
// wrong place.
const hasSkillDoc = str => str.includes('/**') && str.indexOf('**/') > str.indexOf('/**');

export function docHelper(functions, module_name) {
    let docArray = [];
    for (let skillFunc of functions) {
        let str = skillFunc.toString();
        if (hasSkillDoc(str)) {
            let docEntry = `${module_name}.${skillFunc.name}\n`;
            docEntry += str.substring(str.indexOf('/**') + 3, str.indexOf('**/')).trim();
            docArray.push(docEntry);
        }
    }
    return docArray;
}

// maps each documented function, like 'skills.placeBlock', to its call signature and the first line of its docs
export function getSkillSignatures() {
    let signatures = {};
    for (let [module_name, module] of [['skills', skills], ['world', world]]) {
        for (let skillFunc of Object.values(module)) {
            let str = skillFunc.toString();
            if (!hasSkillDoc(str)) continue;
            let params = str.substring(str.indexOf('(') + 1, str.indexOf(') {'));
            let doc = str.substring(str.indexOf('/**') + 3, str.indexOf('**/'));
            let summary = doc.split('\n').map(line => line.replace(/^\s*\*?\s*/, '')).find(line => line.length > 0 && !line.startsWith('@')) || '';
            signatures[`${module_name}.${skillFunc.name}`] = `${module_name}.${skillFunc.name}(${params}): ${summary}`;
        }
    }
    return signatures;
}

export function getSkillDocs() {
    let docArray = [];
    docArray = docArray.concat(docHelper(Object.values(skills), 'skills'));
    docArray = docArray.concat(docHelper(Object.values(world), 'world'));
    return docArray;
}

export type Guide={faults:string[];points:{number:string;text:string}[]};

export function formatGuide(guide?:Guide){
 const lines:string[]=[];
 if(guide?.faults.length) lines.push("Watch for in this project: "+guide.faults.slice(0,3).join(" · "));
 if(guide?.points.length){
   lines.push("One proof per line. Point 1: test name and result, file <path> or picture <reference>.");
   for(const p of guide.points)lines.push("[ ] "+p.number+". "+p.text);
 }
 return lines.join("\n");
}

// Nova Proxy - a fix for logging in through a pop-up window
//
// "Sign in with Google" opens a pop-up, which sends its answer to the site with
// opener.postMessage(). The site ignores it unless the browser says it came from
// Google. Under Scramjet every site is really on Nova's address, so Scramjet attaches
// the real sender itself. It works the sender out from an object in the message, and
// when the message is only text there is none: it then named the *receiving* site as
// the sender, and the answer was ignored.
//
// Scramjet turns every x.postMessage(...) into $scramjet$wrappostmessage(x).postMessage(...),
// and that function belongs to the page that is sending. So here it also passes along
// an empty list made by that page, which is all Scramjet needs. The list sits where
// objects to hand over go, so the site receives exactly the same message.

const HELPER = /(\((\w+),\w+\.config\.globals\.wrappostmessagefn,\{value:)function\((\w+)\)\{return \3&&"function"==typeof \3\.postMessage\?\{postMessage:\3\.postMessage\.bind\(\3\)\}:\3\}/;

export function fixScramjet(code) {
	let fixed = false;
	const result = code.replace(HELPER, (_, before, self) => {
		fixed = true;
		return `${before}function(target){
	if(!target||typeof target.postMessage!=="function")return target;
	let isWindow=false;
	try{isWindow=target.window===target}catch{}
	if(!isWindow)return{postMessage:target.postMessage.bind(target)};
	return{postMessage(...args){
		if(!args.length)return target.postMessage();
		const options=args[1]!==null&&typeof args[1]==="object"?args[1]:{targetOrigin:args[1],transfer:args[2]};
		return target.postMessage(args[0],options.targetOrigin??"/",options.transfer??new ${self}.Array);
	}};
}`;
	});
	return { code: result, fixed };
}

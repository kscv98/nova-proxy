// Nova Proxy - the games shown in free-games.html
//
// Only add games whose author released them under an open-source licence. Most
// "unblocked games" collections are copies of commercial games.
//
// "cdn" points at one exact version (the long code after the @) of the author's
// own repository, so a later change there can't alter what your users run. To get
// that code for another game: open the repo on GitHub, open the newest commit, and
// copy its full id. The folder must contain the game's index.html.

"use strict";

const NOVA_GAMES = [
	{
		id: "2048",
		name: "2048",
		category: "Puzzle",
		description: "Slide matching tiles together until you reach 2048. Arrow keys or swipe.",
		cdn: "https://cdn.jsdelivr.net/gh/gabrielecirulli/2048@478b6ec346e3787f589e4af751378d06ded4cbbc/",
		author: "Gabriele Cirulli",
		license: "MIT",
		source: "https://github.com/gabrielecirulli/2048",
	},
	{
		id: "hextris",
		name: "Hextris",
		category: "Puzzle",
		description: "Spin the hexagon so falling blocks line up by color. Left and right arrows.",
		cdn: "https://cdn.jsdelivr.net/gh/Hextris/hextris@3f4847dc8fd7dab3d1c87e6324b9159d92fbd396/",
		author: "Hextris team",
		license: "GPL-3.0",
		source: "https://github.com/Hextris/hextris",
	},
	{
		id: "astray",
		name: "Astray",
		category: "Puzzle",
		description: "Roll a ball through 3D mazes that keep growing. Arrow keys.",
		cdn: "https://cdn.jsdelivr.net/gh/wwwtyro/Astray@d3c4f61f2cbbe35752fbfa205f85a41d7f9fe0f0/",
		author: "Rye Terrell",
		license: "Unlicense",
		source: "https://github.com/wwwtyro/Astray",
	},
	{
		id: "clumsy-bird",
		name: "Clumsy Bird",
		category: "Arcade",
		description: "Flap between the pipes for as long as you can. Space or click.",
		cdn: "https://cdn.jsdelivr.net/gh/ellisonleao/clumsy-bird@fae3d487d5102af29fb3f78431cbd45e9b83aed3/",
		author: "Ellison Leão",
		license: "GPL-3.0",
		source: "https://github.com/ellisonleao/clumsy-bird",
	},
	{
		id: "hexgl",
		name: "HexGL",
		category: "Racing",
		description: "Futuristic 3D racing. Arrow keys to steer, A and D to drift. Needs a decent computer.",
		cdn: "https://cdn.jsdelivr.net/gh/BKcore/HexGL@6addc95a2fce3bf05f4d751823cc054c61a16d68/",
		author: "Thibaut Despoulain",
		license: "MIT",
		source: "https://github.com/BKcore/HexGL",
	},
	{
		id: "a-dark-room",
		name: "A Dark Room",
		category: "Adventure",
		description: "Start with a dying fire and find out what's outside. Mostly text, and it goes deep.",
		cdn: "https://cdn.jsdelivr.net/gh/doublespeakgames/adarkroom@1fada4620b6c66bd07bf15a3f1eb8223df8bc1d7/",
		author: "Doublespeak Games",
		license: "MPL-2.0",
		source: "https://github.com/doublespeakgames/adarkroom",
	},
];

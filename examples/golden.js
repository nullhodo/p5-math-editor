// 黄金比を3通りの式で求めて、ひまわりの種を並べる
function setup() {
  createCanvas(320, 960);
  noStroke();
}

function draw() {
  background(255);

  // n重分数
  let a = 1 + 1 / (1 + 1 / (1 + 1 / (1 + 1 / (1 + 1 / (1 + 1 / 2)))));

  // n重根号
  let b = sqrt(1 + sqrt(1 + sqrt(1 + sqrt(1 + sqrt(1 + sqrt(2))))));

  // 解の公式
  let c = (1 + sqrt((-1) ** 2 + 4 * 1 * 1)) / (2 * 1);

  flower(a, height / 6);
  flower(b, height / 2);
  flower(c, 5 * height / 6);
}

function flower(phi, y) {
  let e = (1 + 1 / 2 ** 10) ** 2 ** 10;
  let wave = 75 * (1 + sin(frameCount / 40));

  for (let n = 1; n <= 2 ** 2 ** 3; n++) {
    let angle = TWO_PI * n / phi ** 2;
    let r = 9 * sqrt(n);
    let glow = e ** (-(((r - wave) / 30) ** 2) / 2);

    fill(lerp(27, 184, glow), lerp(27, 20, glow), lerp(27, 79, glow));
    circle(width / 2 + r * cos(angle), y + r * sin(angle), 4 + 7 * glow);
  }
}

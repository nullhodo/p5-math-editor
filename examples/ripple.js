function setup() {
  createCanvas(320, 320);
  noStroke();
}

function draw() {
  background(255);
  fill(184, 20, 79);

  for (let x = 10; x < width; x += 20) {
    for (let y = 10; y < height; y += 20) {
      let dx = x - width / 2;
      let dy = y - height / 2;
      let d = sqrt(dx ** 2 + dy ** 2);
      circle(x, y, 9 + 7 * sin((d - frameCount) / 16));
    }
  }
}

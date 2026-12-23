function setup() {
  createCanvas(320, 320);
  noStroke();
}

function draw() {
  background(255);
  fill(184, 20, 79);

  for (let i = 0; i < 12; i++) {
    let x = (i + 1 / 2) * width / 12;
    let y = height / 2 + sin(frameCount / 20 + i / 2) * height / 4;
    circle(x, y, (width - 80) / 12);
  }
}

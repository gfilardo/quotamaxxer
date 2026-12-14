import Foundation
import NaturalLanguage

let input = try JSONDecoder().decode([String].self, from: FileHandle.standardInput.readDataToEndOfFile())
guard let embedding = NLEmbedding.wordEmbedding(for: .english) else { exit(1) }
let vectors = input.map { text -> [Float] in
    var sum = Array(repeating: 0.0, count: embedding.dimension)
    let words = Set(text.lowercased().components(separatedBy: CharacterSet.letters.inverted).filter { $0.count > 2 })
    for word in words.sorted() {
        guard let vector = embedding.vector(for: String(word)) else { continue }
        for i in vector.indices { sum[i] += vector[i] }
    }
    let norm = max(1e-10, sqrt(sum.reduce(0) { $0 + $1 * $1 }))
    return sum.map { Float($0 / norm) }
}
FileHandle.standardOutput.write(try JSONEncoder().encode(vectors))

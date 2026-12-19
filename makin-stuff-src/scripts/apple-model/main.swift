// Reads {"system": "...", "prompt": "..."} on stdin, answers with the Mac's built-in on-device model on stdout.
import Foundation
import FoundationModels

struct Req: Decodable { let system: String; let prompt: String }
let data = FileHandle.standardInput.readDataToEndOfFile()
let req = try JSONDecoder().decode(Req.self, from: data)
let model = SystemLanguageModel.default
guard case .available = model.availability else {
  FileHandle.standardError.write("UNAVAILABLE: \(model.availability)\n".data(using: .utf8)!)
  exit(2)
}
let session = LanguageModelSession(instructions: req.system)
do {
  let r = try await session.respond(to: req.prompt)
  print(r.content)
} catch {
  FileHandle.standardError.write("ERROR: \(error)\n".data(using: .utf8)!)
  exit(1)
}
